#!/usr/bin/env bash
# Puts a backup made by backup.sh back, on this computer or a new one. REPLACES everything Boshi
# has now: health records, uploaded files and portal connections.
#
# It checks the backup, backs up what is there now, and asks before changing anything. The backup is
# loaded next to the current data and swapped in only once all of it has loaded.
#
# Settings: on a new computer (no deploy/.env yet) the ones in the backup are used. An existing
# deploy/.env is never changed.
#
# An encrypted backup asks for the passphrase it was made with.
#
# Usage, from anywhere:  bash deploy/scripts/restore.sh <backup> [--skip-backup]
#   <backup> is a folder made by backup.sh, or a .tar file downloaded from Boshi's web app
#   --skip-backup   don't back up the current data first (for when it is too broken to back up)
set -euo pipefail
umask 077

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
usage() {
  echo "Usage: bash deploy/scripts/restore.sh <backup folder or .tar file> [--skip-backup]" >&2
  exit 2
}
stop() {
  echo "$*" >&2
  exit 1
}

from="" skip_backup=0
for arg in "$@"; do
  case "$arg" in
    --skip-backup) skip_backup=1 ;;
    -*) usage ;;
    *)
      if [[ -n "$from" ]]; then usage; fi
      from="$arg"
      ;;
  esac
done
[[ -n "$from" ]] || usage
unpacked=""
drop_unpacked() { if [[ -n "$unpacked" ]]; then rm -rf "$unpacked"; fi; }
if [[ -f "$from" && "$from" == *.tar ]]; then
  # Downloaded from Boshi's web app: the same folder in one file. Unpacked next to it, where
  # there was room for the backup, and still encrypted.
  unpacked="$(mktemp -d "$(cd "$(dirname "$from")" && pwd)/.boshi-restore.XXXXXX")"
  trap drop_unpacked EXIT
  echo "Unpacking ..."
  tar -xf "$from" -C "$unpacked" --strip-components=1 ||
    stop "The backup is damaged or was not downloaded completely. Nothing was changed."
  from="$unpacked"
fi
[[ -d "$from" ]] || stop "There is no backup $from."
from="$(cd "$from" && pwd)"

cd "$deploy_dir"
# Whose data: this copy's own, by the name in its Compose file, so never another Boshi's.
project="${COMPOSE_PROJECT_NAME:-$(sed -n 's/^name: *//p' compose.yaml)}"
[[ -n "$project" ]] || { echo "deploy/compose.yaml has no name, so its data can't be found." >&2; exit 1; }
busybox="$(sed -n 's/^ *image: \(busybox:.*\)$/\1/p' compose.yaml)"

# --- Checks: nothing is changed until all of them pass.

[[ -f "$from/info.txt" ]] || stop "This is not a complete Boshi backup: info.txt is missing."
info() { sed -n "s/^$1=//p" "$from/info.txt"; }
case "$(info format)" in
  1) ext="" needed="" ;;
  2) ext=.age needed=key.age ;;
  *) stop "This backup was made by a newer Boshi. Update Boshi, then try again." ;;
esac
for file in SHA256SUMS "database.dump$ext" "files.tar$ext" "connector.tar$ext" $needed; do
  [[ -f "$from/$file" ]] || stop "This is not a complete Boshi backup: $file is missing."
done
has_settings=0
if [[ -f "$from/settings.env$ext" ]]; then has_settings=1; fi

echo "Checking the backup ..."
checksum() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
(cd "$from" && checksum -c SHA256SUMS >/dev/null) ||
  stop "The backup is damaged: its files are not as they were saved. Nothing was changed."

wanted="$(sed -n 's/^ *image: \(medplum\/medplum-server:.*\)$/\1/p' compose.yaml)"
if [[ "$(info medplum)" != "$wanted" ]]; then
  stop "This backup needs $(info medplum), but this copy of Boshi runs $wanted.
Use the Boshi version the backup was made with, restore, then update. Nothing was changed."
fi

# The unlocked key stays in memory; the files are unlocked only as they are loaded.
secret=""
if [[ -n "$ext" ]]; then
  if ! { command -v age && command -v age-keygen; } >/dev/null; then
    stop "This backup is encrypted, and opening it needs a small free tool called age.
Install it (Debian or Ubuntu: sudo apt install age; Mac: brew install age), then run this again."
  fi
  echo "This backup is encrypted. Type the passphrase it was made with."
  for try in 1 2 3; do
    if secret="$(age -d "$from/key.age")" && [[ -n "$secret" ]]; then break; fi
    secret=""
    if ((try < 3)); then echo "That didn't work. Try again." >&2; fi
  done
  [[ -n "$secret" ]] || stop "The backup could not be opened. Nothing was changed."
fi
open() { # what is in this file of the backup
  if [[ -n "$ext" ]]; then
    age -d -i <(printf '%s\n' "$secret") "$from/$1.age"
  else
    cat "$from/$1"
  fi
}
if [[ -n "$ext" ]]; then
  if [[ "$secret" == *AGE-SECRET-KEY-PQ-* ]] && ! age-keygen -pq >/dev/null 2>&1; then
    stop "This backup needs age 1.3 or later, and the one here is older. Update it from
https://github.com/FiloSottile/age/releases, then run this again. Nothing was changed."
  fi
  echo "Opening it ..."
  for file in database.dump files.tar connector.tar; do
    open "$file" >/dev/null || stop "The backup can't be read: $file won't open. Nothing was changed."
  done
fi
settings=""
if ((has_settings)); then
  settings="$(open settings.env)" || stop "The backup's settings can't be read. Nothing was changed."
fi

if [[ -f .env ]] && ((has_settings)); then
  # Without the same values, portal connections can't be read and invites stop working.
  for key in BOSHI_CONNECTOR_KEY BOSHI_SETUP_CLIENT_ID BOSHI_SETUP_CLIENT_SECRET; do
    saved="$(sed -n "s/^$key=//p" <<<"$settings" | tail -n 1)"
    current="$(sed -n "s/^$key=//p" .env | tail -n 1)"
    if [[ -n "$saved" && "$saved" != "$current" ]]; then
      stop "The backup comes from a Boshi with other settings ($key differs).
To use the backup's settings, rename $deploy_dir/.env (keep it) and run this again.
Nothing was changed."
    fi
  done
fi

# --- Ask.

has_data=0
if docker volume inspect "${project}_postgres-data" >/dev/null 2>&1; then has_data=1; fi

echo
echo "Backup made: $(info made)"
if ((has_data)); then
  echo "Everything Boshi has now will be REPLACED, and Boshi will be off for a few minutes."
  if ((skip_backup)); then echo "The current data will NOT be backed up first."; fi
fi
printf 'Type "restore" to go on: '
read -r answer || answer=""
[[ "$answer" == restore ]] || stop "Nothing was changed."
echo

# --- Get ready. The current records stay as they are until the swap.

swapping=0 finished=0
on_exit() {
  drop_unpacked
  if ((finished)); then return; fi
  echo >&2
  if ((swapping)); then
    echo "The restore stopped partway through the swap. Run it again with the same backup and" >&2
    echo "--skip-backup." >&2
  else
    echo "The restore did not finish. The records Boshi had before are unchanged." >&2
    echo "To start Boshi again: cd \"$deploy_dir\" && docker compose up -d" >&2
  fi
}
trap on_exit EXIT

if [[ ! -f .env ]] && ((has_settings)); then
  printf '%s\n' "$settings" >.env
  echo "Settings put back in $deploy_dir/.env."
fi

# On a new computer, later backups go on with the same passphrase.
if [[ -n "$ext" && ! -s backup-key/public.txt ]]; then
  # public.txt goes last: without it there is no passphrase yet. Its first line says which locked
  # half belongs to it (see backup.sh).
  mkdir -p backup-key
  cp "$from/key.age" backup-key/locked.age
  public="$(printf '%s\n' "$secret" | age-keygen -y)"
  printf '# locked.age %s\n%s\n' "$(checksum backup-key/locked.age | cut -d ' ' -f 1)" "$public" \
    >backup-key/public.txt
  echo "New backups on this computer will use the same passphrase."
fi

echo "Starting the database ..."
docker compose up --no-start # makes the volumes, and builds Boshi's images if there are none
docker compose up -d --wait postgres valkey

if ((has_data && !skip_backup)); then
  echo "Backing up what is there now ..."
  bash "$deploy_dir/scripts/backup.sh"
  echo
fi

echo "Stopping Boshi ..."
docker compose --profile admin stop web backup connector accounts medplum-app medplum-server

sql() { docker compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -U medplum -d postgres; }
in_volume() { # volume, then a shell command; its input is this function's input
  docker run --rm -i -v "${project}_$1:/data" "$busybox" sh -euc "$2"
}

echo "Loading health records ..."
sql <<'SQL'
SET client_min_messages = warning;
DROP DATABASE IF EXISTS boshi_restore;
CREATE DATABASE boshi_restore;
SQL
open database.dump |
  docker compose exec -T postgres pg_restore -U medplum -d boshi_restore --no-owner --exit-on-error

unpack='rm -rf /data/.boshi-restore; mkdir /data/.boshi-restore; tar -C /data/.boshi-restore -xf -'
echo "Loading uploaded files ..."
open files.tar | in_volume binary-data "$unpack"
echo "Loading portal connections ..."
open connector.tar | in_volume connector-data "$unpack"

# --- Swap.

echo "Swapping it in ..."
swapping=1
sql <<'SQL'
DROP DATABASE IF EXISTS medplum WITH (FORCE);
ALTER DATABASE boshi_restore RENAME TO medplum;
-- The database keeps the password it was first made with, which may not be the one in .env.
\getenv password POSTGRES_PASSWORD
ALTER ROLE medplum PASSWORD :'password';
SQL

swap='cd /data
find . -mindepth 1 -maxdepth 1 ! -name .boshi-restore -exec rm -rf {} +
find .boshi-restore -mindepth 1 -maxdepth 1 -exec mv {} . \;
rmdir .boshi-restore'
in_volume binary-data "$swap" </dev/null
in_volume connector-data "$swap" </dev/null

# The cache still holds the old records and sign-ins.
docker compose exec -T valkey valkey-cli FLUSHALL </dev/null >/dev/null

echo "Starting Boshi ..."
finished=1
if docker compose up -d; then
  echo
  echo "Restored. Boshi takes a minute or two to be ready; everyone may need to sign in again."
else
  echo "Everything was restored, but Boshi did not start. Look at: docker compose ps" >&2
  exit 1
fi
