#!/usr/bin/env bash
# Sets up patient portals in deploy/.env: makes the key that encrypts portal tokens
# (BOSHI_CONNECTOR_KEY) and asks for Boshi's two client IDs at Epic: one for Epic's test portal
# (BOSHI_EPIC_CLIENT_ID) and one for real portals (BOSHI_EPIC_PRODUCTION_CLIENT_ID).
# Also adds all three, empty, to deploy/.env.example.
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
      "# keep it, or every portal must be connected again. The client IDs come from fhir.epic.com." >>"$1"
  fi
}

# Asks for a client ID and puts the answer in $answer: empty to keep what is there.
ask_client_id() {
  local key="$1"
  if has_value "$key" "$env_file"; then
    printf 'Paste it here, or press Enter to keep the one already set: '
  else
    printf 'Paste it here, or press Enter to add it later: '
  fi
  read -r answer
  answer="${answer//[[:space:]]/}"
  if [[ -n "$answer" && ! "$answer" =~ ^[A-Za-z0-9-]{8,64}$ ]]; then
    echo "That does not look like a client ID (letters, digits and dashes). Nothing was changed." >&2
    exit 1
  fi
}

save_client_id() {
  local key="$1" value="$2"
  if [[ -n "$value" ]]; then
    set_value "$key" "$value" "$env_file"
    echo "$key: saved."
  elif has_value "$key" "$env_file"; then
    echo "$key: already set; kept."
  else
    echo "$key: not set yet. Run this again when you have it."
  fi
}

echo "Both client IDs are on fhir.epic.com, on your app's page."
echo
echo "1 of 2: Non-Production Client ID, for Epic's test portal with made-up patients."
ask_client_id BOSHI_EPIC_CLIENT_ID
test_id="$answer"
echo
echo "2 of 2: Production Client ID, for real portals. It works once the app is marked"
echo "\"Ready for Production\" at Epic."
ask_client_id BOSHI_EPIC_PRODUCTION_CLIENT_ID
production_id="$answer"
echo

if [[ -n "$production_id" && "$production_id" == "$test_id" ]]; then
  echo "Those two are the same, but Epic gives an app two different ones. Nothing was changed." >&2
  exit 1
fi

new_key=0
has_value BOSHI_CONNECTOR_KEY "$env_file" || new_key=1

if ((new_key)) || [[ -n "$test_id$production_id" ]]; then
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
save_client_id BOSHI_EPIC_CLIENT_ID "$test_id"
save_client_id BOSHI_EPIC_PRODUCTION_CLIENT_ID "$production_id"

if [[ -f "$example_file" ]]; then
  add_comment "$example_file"
  for key in BOSHI_CONNECTOR_KEY BOSHI_EPIC_CLIENT_ID BOSHI_EPIC_PRODUCTION_CLIENT_ID; do
    grep -qE "^$key=" "$example_file" || set_value "$key" "" "$example_file"
  done
fi

cat <<EOF

Next:
  cd "$deploy_dir" && docker compose up -d --build
EOF
