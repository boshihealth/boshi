#!/usr/bin/env bash
# Makes one encrypted backup as a single .tar file, for the backup service (src/main.ts). Inside is
# the same folder deploy/scripts/backup.sh makes, so deploy/scripts/restore.sh can put it back. Keep
# the two scripts in step.
#
# Runs in the service's container: Boshi's data is mounted read-only, and only encrypted files are
# ever written to the work folder.
#
# Usage: make-backup.sh <name> <Medplum image the database belongs to>
set -euo pipefail
umask 077

name="$1" medplum="$2"
key_dir="${BOSHI_BACKUP_KEY_DIR:-/backup-key}"
settings_file="${BOSHI_BACKUP_SETTINGS:-/deploy/.env}"
data="${BOSHI_BACKUP_DATA_DIR:-/data}"
work="${BOSHI_BACKUP_WORK_DIR:-/work}/$name"
mkdir "$work"

# The two halves of the backup key must belong together, or nobody could open the backup. (A key made
# before this was noted in public.txt has no such line.)
cp "$key_dir/locked.age" "$work/key.age"
public="$(cat "$key_dir/public.txt")"
fits="$(sed -n 's/^# locked.age //p' <<<"$public")"
if [[ -n "$fits" && "$fits" != "$(sha256sum <"$work/key.age" | cut -d ' ' -f 1)" ]]; then
  echo "The two halves of the backup key do not belong together. Set the passphrase again." >&2
  exit 1
fi

# A second key, made for this backup, kept only in memory and forgotten at the end, opens the files
# to check them without the passphrase. It must be of the same kind as the backup key.
if grep -q '^age1pq1' <<<"$public"; then
  check_key="$(age-keygen -pq 2>/dev/null)"
else
  check_key="$(age-keygen -pq=false 2>/dev/null)"
fi
check_public="$(printf '%s\n' "$check_key" | age-keygen -y)"

save() { age -R <(printf '%s\n' "$public") -r "$check_public" >"$work/$1.age"; }
open() { age -d -i <(printf '%s\n' "$check_key") "$work/$1.age"; }

# The database goes first: every file it mentions is then already there when the files are copied.
# PGHOST, PGUSER, PGDATABASE and PGPASSWORD come from the environment.
pg_dump --format=custom --no-owner | save database.dump
tar -C "$data/files" -cf - . | save files.tar
tar -C "$data/connector" -cf - . | save connector.tar
save settings.env <"$settings_file"

# Each reader may stop before the end of its file; reading the rest checks all of it.
open database.dump | {
  pg_restore --list >/dev/null
  cat >/dev/null
}
for file in files.tar connector.tar; do
  open "$file" | {
    tar -tf - >/dev/null
    cat >/dev/null
  }
done
open settings.env | cmp -s - "$settings_file"

{
  echo "format=2"
  echo "made=$(date '+%Y-%m-%d %H:%M %Z')"
  echo "medplum=$medplum"
} >"$work/info.txt"
(cd "$work" && sha256sum -- * >"$work.sums" && mv "$work.sums" SHA256SUMS)

cd "$(dirname "$work")"
tar -cf "$name.tar" "$name"
tar -df "$name.tar"
rm -rf "$work"
