#!/usr/bin/env bash
# Sets the backup passphrase, for the backup service (src/main.ts): makes a new key pair whose secret
# half is locked with it, as deploy/scripts/backup.sh does. Keep the two scripts in step.
#
# Input: the new passphrase on one line and the current one on the next (empty if there is none).
# They are never written to disk, and never in a command line or the environment.
#
# Ends with 3 if the current passphrase is wrong.
set -euo pipefail
umask 077

key_dir="${BOSHI_BACKUP_KEY_DIR:-/backup-key}"
IFS= read -r new_passphrase
IFS= read -r current || current=""

lock() { AGE_PASSPHRASE_FD=5 age -e -j batchpass 5< <(printf '%s' "$new_passphrase"); }
unlock() { AGE_PASSPHRASE_FD=5 age -d -j batchpass "$2" 5< <(printf '%s' "$1"); }

if [[ -s "$key_dir/public.txt" && -s "$key_dir/locked.age" ]]; then
  unlock "$current" "$key_dir/locked.age" >/dev/null 2>&1 || exit 3
fi

secret="$(age-keygen -pq 2>/dev/null)"
printf '%s\n' "$secret" | lock >"$key_dir/locked.age.new"
[[ "$(unlock "$new_passphrase" "$key_dir/locked.age.new")" == "$secret" ]]
{
  # Says which locked half belongs to it. If this stops between the two moves below, a backup is
  # refused instead of being made with halves that don't fit.
  echo "# locked.age $(sha256sum <"$key_dir/locked.age.new" | cut -d ' ' -f 1)"
  printf '%s\n' "$secret" | age-keygen -y
} >"$key_dir/public.txt.new"

# Whoever owns Boshi's folder must be able to use the key too, with deploy/scripts/backup.sh.
chown --reference="$key_dir" "$key_dir/locked.age.new" "$key_dir/public.txt.new"
mv -f "$key_dir/locked.age.new" "$key_dir/locked.age"
mv -f "$key_dir/public.txt.new" "$key_dir/public.txt"
