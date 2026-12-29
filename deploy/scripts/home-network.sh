#!/usr/bin/env bash
# Lets other devices on your home network open Boshi, without a VPN. Changes three settings in
# deploy/.env, keeps a copy of the file from before (readable by you only), and prints no secrets.
# Safe to run more than once, e.g. after your router gave this computer another address.
#
# Usage, from anywhere:  bash deploy/scripts/home-network.sh [address]
#   address: this computer's address or name on your network, if the script can't tell
#   --off    only this computer (and a VPN, if you set one up) can open Boshi again
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
settings="${BOSHI_SETTINGS_FILE:-$deploy_dir/.env}" # tests use another file
arg="${1:-}"

if [[ ! -f "$settings" ]]; then
  echo "No deploy/.env yet. Run ./scripts/generate-env.sh first." >&2
  exit 1
fi

# The value of KEY, or nothing (last line wins, as in Compose). Never used for secrets.
value_of() { grep -E "^$1=" "$settings" | tail -n 1 | cut -d= -f2- | tr -d "\"'" || true; }

set_value() {
  local rest
  rest="$(grep -vE "^$1=" "$settings" || true)"
  # Written into the same file, so its owner and permissions stay.
  printf '%s\n%s=%s\n' "$rest" "$1" "$2" >"$settings"
}

# 192.168.x.x, 10.x.x.x and 172.16-31.x.x: addresses that only work inside a home.
is_private() { [[ "$1" =~ ^(192\.168|10\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]+\.[0-9]+$ ]]; }

find_address() {
  if command -v ip >/dev/null 2>&1; then
    # The address this computer would use to go online. Nothing is sent.
    ip -4 route get 192.0.2.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1
  elif command -v ipconfig >/dev/null 2>&1; then
    ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true
  fi
}

web_origin="$(value_of BOSHI_WEB_ORIGIN)"
port="$(value_of BOSHI_WEB_PORT)"
port="${port:-8105}"

keep_copy() {
  local copy
  copy="$settings.bak-$(date +%Y%m%d-%H%M%S)"
  (umask 077 && cat "$settings" >"$copy")
  echo "The settings from before are in deploy/$(basename "$copy")."
}

# Whether the main address is this computer or a home one, not a VPN or a domain name.
main_is_home() {
  local host="${web_origin#*://}"
  host="${host%%[:/]*}"
  [[ "$web_origin" != https://* ]] &&
    { [[ -z "$host" || "$host" == 127.* || "$host" == *.local || "$host" != *.* ]] ||
      is_private "$host"; }
}

if [[ "$arg" == --off ]]; then
  keep_copy
  set_value BOSHI_WEB_BIND_ADDRESS 127.0.0.1
  set_value BOSHI_HOME_ORIGIN ""
  if main_is_home; then
    set_value BOSHI_WEB_ORIGIN "http://localhost:$port"
  fi
  echo "Off: other devices on your network can't open Boshi. To apply it:"
  echo "  cd \"$deploy_dir\" && docker compose up -d"
  exit 0
fi

address="${arg:-$(find_address)}"
if [[ -z "$address" ]]; then
  echo "Couldn't find this computer's address on your network. Look it up in your router or your" >&2
  echo "network settings, then run:  bash deploy/scripts/home-network.sh <address>" >&2
  exit 1
fi
if ! [[ "$address" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then
  echo "\"$address\" isn't an address like 192.168.1.20 or a name like boshi.local." >&2
  exit 1
fi
if [[ "$address" =~ ^[0-9.]+$ ]] && ! is_private "$address"; then
  echo "$address isn't a home network address, so Boshi could be open to the internet there." >&2
  echo "Nothing was changed." >&2
  exit 1
fi

new_origin="http://$address:$port"
keep_copy
# Every network this computer is on, as its own address can change.
set_value BOSHI_WEB_BIND_ADDRESS 0.0.0.0
if main_is_home; then
  set_value BOSHI_WEB_ORIGIN "$new_origin"
  set_value BOSHI_HOME_ORIGIN ""
else
  # The main address is for a VPN or a domain name: it stays, and this one works next to it.
  set_value BOSHI_HOME_ORIGIN "$new_origin"
  echo "Boshi also stays at $web_origin."
fi

cat <<TEXT
At home, Boshi will be at $new_origin. To apply it:
  cd "$deploy_dir" && docker compose up -d

- In your router, give this computer a fixed address ("DHCP reservation"), or this one can change.
- On plain http, someone else on your Wi-Fi could read what is sent. Only use it on a network you
  trust, with a password, and never forward port $port on your router.
TEXT
