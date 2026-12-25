#!/usr/bin/env bash
# Backs up everything Boshi keeps: health records, uploaded files, portal connections and settings.
# Boshi keeps running while it works. Restore with restore.sh.
#
# The backup is a folder that holds your family's health records and every Boshi password, and it
# is NOT encrypted. Keep it somewhere private, and keep a copy off this computer.
#
# Usage, from anywhere:  bash deploy/scripts/backup.sh [folder to put it in]
# The folder is ~/boshi-backups unless you name another.
set -euo pipefail
umask 077

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
into="${1:-$HOME/boshi-backups}"

if [[ "$into" == -* || $# -gt 1 ]]; then
  echo "Usage: bash deploy/scripts/backup.sh [folder to put it in]" >&2
  exit 2
fi

mkdir -p "$into"
into="$(cd "$into" && pwd)"
name="boshi-backup-$(date +%Y%m%d-%H%M%S)"
work="$into/$name.partial"
mkdir "$work" # fails if one is already being made this second

finished=0
cleanup() {
  if ! ((finished)); then
    rm -rf "$work"
    echo "The backup did not finish, and nothing was kept. See the message above." >&2
  fi
}
trap cleanup EXIT

cd "$deploy_dir"
project="${COMPOSE_PROJECT_NAME:-boshi}"
busybox="$(sed -n 's/^ *image: \(busybox:.*\)$/\1/p' compose.yaml)"

if ! docker compose exec -T postgres pg_isready -q -U medplum -d medplum </dev/null; then
  echo "Boshi's database is not running. Start it first: cd \"$deploy_dir\" && docker compose up -d" >&2
  exit 1
fi

# The version whose database this is: what is running, not what compose.yaml would start next.
medplum="$(docker compose ps -a --format '{{.Image}}' medplum-server | head -n 1)"
if [[ -z "$medplum" ]]; then
  medplum="$(sed -n 's/^ *image: \(medplum\/medplum-server:.*\)$/\1/p' compose.yaml)"
fi

# The database goes first: every file it mentions is then already there when the files are copied.
echo "Health records ..."
docker compose exec -T postgres pg_dump -U medplum -d medplum --format=custom --no-owner \
  </dev/null >"$work/database.dump"

copy_volume() {
  docker volume inspect "${project}_$1" >/dev/null
  docker run --rm -v "${project}_$1:/data:ro" "$busybox" tar -C /data -cf - . >"$work/$2"
}
echo "Uploaded files ..."
copy_volume binary-data files.tar
echo "Portal connections ..."
copy_volume connector-data connector.tar

settings=yes
if [[ -f .env ]]; then
  echo "Settings ..."
  cp .env "$work/settings.env"
else
  settings=no
fi

echo "Checking the backup ..."
docker compose exec -T postgres pg_restore --list <"$work/database.dump" >/dev/null
tar -tf "$work/files.tar" >/dev/null
tar -tf "$work/connector.tar" >/dev/null

{
  echo "format=1"
  echo "made=$(date '+%Y-%m-%d %H:%M %Z')"
  echo "medplum=$medplum"
} >"$work/info.txt"

checksum() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
(cd "$work" && checksum -- * >"$work.sums" && mv "$work.sums" SHA256SUMS)

mv "$work" "$into/$name"
finished=1

echo
echo "Backup saved: $into/$name ($(du -sh "$into/$name" | cut -f 1))"
if [[ "$settings" == no ]]; then
  echo "WARNING: there is no $deploy_dir/.env, so your settings are NOT in it." >&2
fi
echo "It holds health records and passwords and is not encrypted. Keep it private, and keep a"
echo "copy off this computer."
