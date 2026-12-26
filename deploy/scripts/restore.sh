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
# Usage, from anywhere:  bash deploy/scripts/restore.sh <backup folder> [--skip-backup]
#   --skip-backup   don't back up the current data first (for when it is too broken to back up)
set -euo pipefail
umask 077

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
usage() {
  echo "Usage: bash deploy/scripts/restore.sh <backup folder> [--skip-backup]" >&2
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
[[ -d "$from" ]] || stop "There is no folder $from."
from="$(cd "$from" && pwd)"

cd "$deploy_dir"
project="${COMPOSE_PROJECT_NAME:-boshi}"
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
if [[ -n "$ext" && ! -e backup-key ]]; then
  rm -rf backup-key.new
  mkdir backup-key.new
  printf '%s\n' "$secret" | age-keygen -y >backup-key.new/public.txt
  cp "$from/key.age" backup-key.new/locked.age
  mv backup-key.new backup-key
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
docker compose --profile admin stop web connector accounts medplum-app medplum-server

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
