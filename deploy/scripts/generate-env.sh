#!/bin/sh
# Create deploy/.env with strong random secrets, or add newly required ones to an existing .env.
# Usage: ./scripts/generate-env.sh   (from the deploy folder)
# Never changes or prints a value that is already in .env.
set -eu

cd "$(dirname "$0")/.."

random_secret() {
  # 32 random bytes as 64 hex characters.
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

random_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr 'A-Z' 'a-z'
  elif [ -r /proc/sys/kernel/random/uuid ]; then
    cat /proc/sys/kernel/random/uuid
  else
    echo "Need uuidgen or /proc/sys/kernel/random/uuid to make a UUID." >&2
    exit 1
  fi
}

# Append the signing key for file links, if .env doesn't have one yet.
add_signing_key() {
  if grep -q '^BOSHI_SIGNING_KEY=' .env; then
    return 0
  fi
  if ! command -v openssl >/dev/null 2>&1; then
    echo "openssl not found; skipping the signing key (file links will break after restarts)." >&2
    return 0
  fi
  passphrase=$(random_secret)
  key=$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -aes-256-cbc -pass "pass:$passphrase" 2>/dev/null)
  {
    echo ''
    echo '# --- Signing key for links to uploaded files (made by generate-env.sh) ---'
    echo "BOSHI_SIGNING_KEY_PASSPHRASE=$passphrase"
    printf 'BOSHI_SIGNING_KEY="%s"\n' "$key"
  } >> .env
  echo "Added a signing key for file links to deploy/.env."
}

umask 077

if [ -e .env ]; then
  echo "deploy/.env already exists; keeping every value in it."
  add_signing_key
  echo "Next: docker compose up -d"
  exit 0
fi

printf 'Admin email for this Boshi server: '
read -r admin_email
case "$admin_email" in
  *@*) ;;
  *) echo "That does not look like an email address." >&2; exit 1 ;;
esac

sed \
  -e "s|^BOSHI_ADMIN_EMAIL=.*|BOSHI_ADMIN_EMAIL=$admin_email|" \
  -e "s|^BOSHI_ADMIN_PASSWORD=.*|BOSHI_ADMIN_PASSWORD=$(random_secret)|" \
  -e "s|^BOSHI_SETUP_CLIENT_ID=.*|BOSHI_SETUP_CLIENT_ID=$(random_uuid)|" \
  -e "s|^BOSHI_SETUP_CLIENT_SECRET=.*|BOSHI_SETUP_CLIENT_SECRET=$(random_secret)|" \
  -e "s|^BOSHI_DB_PASSWORD=.*|BOSHI_DB_PASSWORD=$(random_secret)|" \
  -e "s|^BOSHI_CACHE_PASSWORD=.*|BOSHI_CACHE_PASSWORD=$(random_secret)|" \
  .env.example > .env
add_signing_key

echo "Created deploy/.env (readable only by you)."
echo "Your admin login is $admin_email; the password is BOSHI_ADMIN_PASSWORD in deploy/.env."

# Asked only when someone is there to answer, so scripts get the closed setting.
if [ -t 0 ]; then
  printf '\nLet phones and computers on your home network open Boshi? [Y/n] '
  read -r home_network || home_network=n
  case "$home_network" in
    [Nn]*) echo "Only this computer, then. To change it later: bash scripts/home-network.sh" ;;
    *) bash scripts/home-network.sh || echo "Boshi will open on this computer only, for now." ;;
  esac
  echo
fi
echo "Next: docker compose up -d"
