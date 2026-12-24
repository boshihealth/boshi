#!/usr/bin/env bash
# Adds the web app's settings (BOSHI_WEB_PORT, BOSHI_WEB_ORIGIN) to deploy/.env and
# deploy/.env.example, for stacks set up before Compose served the web app.
#
# Safe to run more than once. It never prints the file, only the two settings it manages
# (which hold no secrets), and keeps a backup of .env (readable by you only) before changing it.
#
# Usage, from anywhere:  bash deploy/scripts/add-web-settings.sh [port]
#   port: where the web app listens on this computer (default 8105)
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="$deploy_dir/.env"
example_file="$deploy_dir/.env.example"
port="${1:-8105}"

if ! [[ "$port" =~ ^[0-9]+$ ]] || ((port < 1024 || port > 65535)); then
  echo "The port must be a number from 1024 to 65535." >&2
  exit 1
fi
if [[ ! -f "$env_file" ]]; then
  echo "No $env_file yet. Copy .env.example to .env and fill it in first (see deploy/README.md)." >&2
  exit 1
fi

origin="http://localhost:$port"
comment="# Boshi web app: port on this computer, and the address family members open (invite links point here)."

# The value of KEY in a file, or nothing (last line wins, as in Compose). Only used for the two
# web settings, never for secrets.
value_of() { grep -E "^$1=" "$2" | tail -n 1 | cut -d= -f2- || true; }

# Sets KEY=VALUE in a file: replaces an existing line, or adds one at the end.
set_value() {
  local key="$1" value="$2" file="$3"
  if grep -qE "^$key=" "$file"; then
    sed -i -E "s|^$key=.*|$key=$value|" "$file"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}

update() {
  local file="$1" label="$2" changed=0
  local current_port current_origin
  current_port="$(value_of BOSHI_WEB_PORT "$file")"
  current_origin="$(value_of BOSHI_WEB_ORIGIN "$file")"

  # The dev server's address (5173) was the old default; the served app replaces it.
  local want_origin="$current_origin"
  if [[ -z "$current_origin" || "$current_origin" == *":5173" ]]; then
    want_origin="$origin"
  fi
  local want_port="${current_port:-$port}"

  if [[ "$current_port" == "$want_port" && "$current_origin" == "$want_origin" ]]; then
    echo "$label: already set (BOSHI_WEB_PORT=$current_port, BOSHI_WEB_ORIGIN=$current_origin)."
    return
  fi

  if [[ "$file" == "$env_file" ]]; then
    local backup
    backup="$file.bak-$(date +%Y%m%d-%H%M%S)"
    cp -p "$file" "$backup"
    chmod 600 "$backup"
    echo "$label: backup saved as $(basename "$backup")."
  fi

  # Room for the comment and a blank line when adding the settings for the first time.
  if ! grep -qE '^BOSHI_WEB_(PORT|ORIGIN)=' "$file"; then
    [[ -s "$file" && -n "$(tail -c 1 "$file")" ]] && echo >>"$file"
    printf '\n%s\n' "$comment" >>"$file"
  fi
  [[ "$current_port" != "$want_port" ]] && set_value BOSHI_WEB_PORT "$want_port" "$file" && changed=1
  [[ "$current_origin" != "$want_origin" ]] && set_value BOSHI_WEB_ORIGIN "$want_origin" "$file" && changed=1

  if ((changed)); then
    echo "$label: now BOSHI_WEB_PORT=$want_port, BOSHI_WEB_ORIGIN=$want_origin."
  fi
  if [[ -n "$current_origin" && "$current_origin" != "$want_origin" ]]; then
    echo "$label: BOSHI_WEB_ORIGIN was $current_origin (the dev server); invite links now open the served app."
  fi
}

update "$env_file" ".env"
if [[ -f "$example_file" ]]; then
  update "$example_file" ".env.example"
fi

port_in_env="$(value_of BOSHI_WEB_PORT "$env_file")"
cat <<EOF

Next:
  cd "$deploy_dir" && docker compose up -d --build
Then open $(value_of BOSHI_WEB_ORIGIN "$env_file") (forward port $port_in_env in your SSH tunnel if you use one).
EOF
