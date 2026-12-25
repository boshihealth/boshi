#!/usr/bin/env bash
# Sets up patient portals in deploy/.env: makes the key that encrypts portal tokens
# (BOSHI_CONNECTOR_KEY) and asks for Boshi's client ID at Epic (BOSHI_EPIC_CLIENT_ID).
# Also adds both, empty, to deploy/.env.example.
#
# Safe to run more than once: a key that is already there is never changed, because the saved
# portal connections can't be read without it. Never prints the key. Keeps a backup of .env
# (readable by you only) before changing it.
#
# Usage, from anywhere:  bash deploy/scripts/add-connector-settings.sh
set -euo pipefail
umask 077

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="$deploy_dir/.env"
example_file="$deploy_dir/.env.example"

if [[ ! -f "$env_file" ]]; then
  echo "No $env_file yet. Run deploy/scripts/generate-env.sh first (see deploy/README.md)." >&2
  exit 1
fi

has_value() { grep -qE "^$1=.+" "$2"; }

# Sets KEY=VALUE in a file: replaces an existing line, or adds one at the end. Uses only bash's own
# commands, so the value never shows in the process list or in a temporary file.
set_value() {
  local key="$1" value="$2" file="$3" line found=0 result=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "$key="* ]]; then
      ((found)) || result+="$key=$value"$'\n'
      found=1
    else
      result+="$line"$'\n'
    fi
  done <"$file"
  ((found)) || result+="$key=$value"$'\n'
  printf '%s' "$result" >"$file"
}

add_comment() {
  if ! grep -qE '^BOSHI_(CONNECTOR_KEY|EPIC_CLIENT_ID)=' "$1"; then
    printf '\n%s\n%s\n' \
      "# Patient portals (scripts/add-connector-settings.sh fills these in). The key encrypts portal tokens:" \
      "# keep it, or every portal must be connected again. The client ID comes from fhir.epic.com." >>"$1"
  fi
}

echo "Epic client ID: on fhir.epic.com, open your app and copy its Non-Production Client ID."
if has_value BOSHI_EPIC_CLIENT_ID "$env_file"; then
  printf 'Paste it here, or press Enter to keep the one already set: '
else
  printf 'Paste it here, or press Enter to add it later: '
fi
read -r client_id
client_id="${client_id//[[:space:]]/}"
if [[ -n "$client_id" && ! "$client_id" =~ ^[A-Za-z0-9-]{8,64}$ ]]; then
  echo "That does not look like a client ID (letters, digits and dashes). Nothing was changed." >&2
  exit 1
fi

new_key=0
has_value BOSHI_CONNECTOR_KEY "$env_file" || new_key=1

if ((new_key)) || [[ -n "$client_id" ]]; then
  backup="$env_file.bak-$(date +%Y%m%d-%H%M%S)"
  cp -p "$env_file" "$backup"
  chmod 600 "$backup"
  echo "Backup saved as $(basename "$backup")."
  add_comment "$env_file"
fi
if ((new_key)); then
  # 32 random bytes as 64 hex characters.
  set_value BOSHI_CONNECTOR_KEY "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" "$env_file"
  echo "BOSHI_CONNECTOR_KEY: made a new key."
else
  echo "BOSHI_CONNECTOR_KEY: already set; kept."
fi
if [[ -n "$client_id" ]]; then
  set_value BOSHI_EPIC_CLIENT_ID "$client_id" "$env_file"
  echo "BOSHI_EPIC_CLIENT_ID: saved."
elif has_value BOSHI_EPIC_CLIENT_ID "$env_file"; then
  echo "BOSHI_EPIC_CLIENT_ID: already set; kept."
else
  echo "BOSHI_EPIC_CLIENT_ID: not set yet. Run this again when you have it."
fi

if [[ -f "$example_file" ]]; then
  add_comment "$example_file"
  for key in BOSHI_CONNECTOR_KEY BOSHI_EPIC_CLIENT_ID; do
    grep -qE "^$key=" "$example_file" || set_value "$key" "" "$example_file"
  done
fi

cat <<EOF

Next:
  cd "$deploy_dir" && docker compose up -d --build
EOF
