#!/usr/bin/env bash
# Backs up everything Boshi keeps: health records, uploaded files, portal connections and settings.
# Boshi keeps running while it works. Restore with restore.sh.
#
# The backup is a folder that holds your family's health records and every Boshi password. It is
# encrypted with age (https://age-encryption.org). The first time, you choose a passphrase; after
# that, backups need no typing, so they can run every night. Restoring needs the passphrase, and
# nobody can open the backup without it. Keep a copy of the backup off this computer.
#
# How: a random key pair is made once, in deploy/backup-key/. The public half locks each backup. The
# secret half is itself locked with your passphrase, and a copy goes into every backup.
#
# Usage, from anywhere:  bash deploy/scripts/backup.sh [folder to put it in] [option]
#   --new-passphrase   choose a new passphrase, for this backup and later ones
#   --not-encrypted    don't encrypt this backup: anyone who gets the folder can read it all
# The folder is ~/boshi-backups unless you name another.
set -euo pipefail
umask 077

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
key_dir="$deploy_dir/backup-key"
usage() {
  echo "Usage: bash deploy/scripts/backup.sh [folder to put it in] [--new-passphrase | --not-encrypted]" >&2
  exit 2
}

into="" new_passphrase=0 encrypt=1
for arg in "$@"; do
  case "$arg" in
    --new-passphrase) new_passphrase=1 ;;
    --not-encrypted) encrypt=0 ;;
    -*) usage ;;
    *)
      if [[ -n "$into" ]]; then usage; fi
      into="$arg"
      ;;
  esac
done
if ((new_passphrase && !encrypt)); then usage; fi
into="${into:-$HOME/boshi-backups}"

if ((encrypt)) && ! { command -v age && command -v age-keygen; } >/dev/null; then
  echo "Backups are encrypted with a small free tool called age, which isn't installed here." >&2
  echo "Install it (Debian or Ubuntu: sudo apt install age; Mac: brew install age), then run this" >&2
  echo "again. Or add --not-encrypted, if you will protect the backup yourself." >&2
  exit 1
fi

# age has two kinds of key, and one file can't be locked with both. The newer kind (age 1.3 and
# later) is made to withstand quantum computers, so use it where there is a choice.
new_kind() { age-keygen -pq 2>/dev/null; }
old_kind() { age-keygen -pq=false 2>/dev/null || age-keygen 2>/dev/null; }

# Makes the key pair and asks for the passphrase that locks its secret half, which is never
# written to disk unlocked.
make_key() {
  if ! { : </dev/tty; } 2>/dev/null; then
    echo "Backups need a passphrase first. Run this once yourself, in a terminal." >&2
    return 1
  fi
  cat <<'TEXT'
Choose a passphrase for your backups. You need it to restore them.

  - Make it long: at least 16 characters, or five or six random words. Don't reuse a password.
  - Or press Enter without typing anything, and one is made for you and shown once.
  - Save it now, in a password manager or on paper, and not only on this computer.
    If it is lost, nobody can open your backups.

TEXT
  local secret new="$key_dir.new"
  secret="$(new_kind || old_kind)" || return 1
  rm -rf "$new"
  mkdir "$new" || return 1
  if ! printf '%s\n' "$secret" | age-keygen -y >"$new/public.txt" ||
    ! printf '%s\n' "$secret" | age -p >"$new/locked.age"; then
    rm -rf "$new"
    echo "No passphrase was set." >&2
    return 1
  fi
  # Says which locked half belongs to it. If this stops between the two moves below, the next backup
  # asks for a passphrase again instead of being made with halves that don't fit.
  echo "# locked.age $(sum_of "$new/locked.age")" >>"$new/public.txt"
  # Earlier backups hold their own copy of the earlier key, so it isn't needed here any more. The
  # folder itself stays: Boshi's backup service (Import & Export → Backup) has it open.
  mkdir -p "$key_dir"
  mv -f "$new/locked.age" "$key_dir/locked.age"
  mv -f "$new/public.txt" "$key_dir/public.txt"
  rmdir "$new"
  echo
}
sum_of() { checksum "$1" | cut -d ' ' -f 1; }
checksum() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
key_ready() {
  [[ -s "$key_dir/public.txt" && -s "$key_dir/locked.age" ]] || return 1
  local fits
  fits="$(sed -n 's/^# locked.age //p' "$key_dir/public.txt")" # keys made earlier don't say
  [[ -z "$fits" || "$fits" == "$(sum_of "$key_dir/locked.age")" ]]
}
if ((encrypt)) && { ((new_passphrase)) || ! key_ready; }; then
  make_key || exit 1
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
# Whose data: this copy's own, by the name in its Compose file, so never another Boshi's.
project="${COMPOSE_PROJECT_NAME:-$(sed -n 's/^name: *//p' compose.yaml)}"
[[ -n "$project" ]] || { echo "deploy/compose.yaml has no name, so its data can't be found." >&2; exit 1; }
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

# Encrypting: everything goes straight into age, so no unlocked copy touches the disk. A second key,
# made for this backup, kept only in memory and forgotten at the end, lets the script open the files
# to check them without asking for the passphrase.
check_key=""
if ((encrypt)); then
  if grep -q '^age1pq1' "$key_dir/public.txt"; then
    if ! check_key="$(new_kind)"; then
      echo "The age tool here is older than the one your backup key was made with. Update age to 1.3" >&2
      echo "or later, then run this again." >&2
      exit 1
    fi
  else
    check_key="$(old_kind)"
    if new_kind >/dev/null; then
      echo "Your backup key is of age's older kind. To move to the newer one, run this once with"
      echo "--new-passphrase (the passphrase can stay the same)."
    fi
  fi
  check_public="$(printf '%s\n' "$check_key" | age-keygen -y)"
  cp "$key_dir/locked.age" "$work/key.age"
fi
save() { # its input goes to this file
  if ((encrypt)); then
    age -R "$key_dir/public.txt" -r "$check_public" >"$work/$1.age"
  else
    cat >"$work/$1"
  fi
}
open() { # what is in this file
  if ((encrypt)); then
    age -d -i <(printf '%s\n' "$check_key") "$work/$1.age"
  else
    cat "$work/$1"
  fi
}

# The database goes first: every file it mentions is then already there when the files are copied.
echo "Health records ..."
docker compose exec -T postgres pg_dump -U medplum -d medplum --format=custom --no-owner \
  </dev/null | save database.dump

copy_volume() {
  docker volume inspect "${project}_$1" >/dev/null
  docker run --rm -v "${project}_$1:/data:ro" "$busybox" tar -C /data -cf - . | save "$2"
}
echo "Uploaded files ..."
copy_volume binary-data files.tar
echo "Portal connections ..."
copy_volume connector-data connector.tar

settings=yes
if [[ -f .env ]]; then
  echo "Settings ..."
  save settings.env <.env
else
  settings=no
fi

echo "Checking the backup ..."
# Each reader may stop before the end of its file; reading the rest checks all of it.
open database.dump | {
  docker compose exec -T postgres pg_restore --list >/dev/null
  cat >/dev/null
}
for file in files.tar connector.tar; do
  open "$file" | {
    tar -tf - >/dev/null
    cat >/dev/null
  }
done
if [[ "$settings" == yes ]]; then open settings.env | cmp -s - .env; fi

{
  echo "format=$((encrypt + 1))" # 1: not encrypted, 2: encrypted
  echo "made=$(date '+%Y-%m-%d %H:%M %Z')"
  echo "medplum=$medplum"
} >"$work/info.txt"

(cd "$work" && checksum -- * >"$work.sums" && mv "$work.sums" SHA256SUMS)

mv "$work" "$into/$name"
finished=1

echo
echo "Backup saved: $into/$name ($(du -sh "$into/$name" | cut -f 1))"
if [[ "$settings" == no ]]; then
  echo "WARNING: there is no $deploy_dir/.env, so your settings are NOT in it." >&2
fi
if ((encrypt)); then
  echo "It is encrypted: restoring it needs your backup passphrase. Keep a copy off this computer."
else
  echo "It holds health records and passwords and is NOT encrypted. Keep it private, and keep a copy"
  echo "off this computer."
fi
