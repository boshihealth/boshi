# deploy

Docker Compose for self-hosting Boshi Health: Medplum's published images (pinned version), Postgres, Valkey (a Redis-compatible cache), and, as they are built, Boshi's own services.

> **Status:** early. Today this runs the Medplum backbone and Boshi's accounts service; the family web app runs from its development server for now, and the connector service is not built yet.

## Quick start

Needs Docker with Compose v2 and about 2 GB of free memory.

```sh
cd deploy
./scripts/generate-env.sh      # creates .env with strong random secrets; asks for your admin email
                               # (run it again after updates: it only adds new values, never changes existing ones)
docker compose up -d           # first start takes a few minutes while Medplum sets up its database
docker compose ps              # wait until medplum-server shows "healthy"
```

Until Boshi's own web app exists, start Medplum's admin app to look around:

```sh
docker compose --profile admin up -d
```

Then open http://localhost:3000 and sign in with the admin email you chose; the password is `BOSHI_ADMIN_PASSWORD` in `deploy/.env`.

## Settings

Everything is set in `deploy/.env`; `.env.example` explains each value. Prefer `generate-env.sh` over editing by hand, so every password is long and random.

If port 3000 or 8103 is already used on your computer, set `BOSHI_APP_PORT` or `BOSHI_SERVER_PORT` (and the matching `BOSHI_APP_ORIGIN` / `BOSHI_SERVER_ORIGIN`).

To reach Boshi from other devices on your network, set `BOSHI_APP_ORIGIN` and `BOSHI_SERVER_ORIGIN` to the address you type in the browser, and `BOSHI_BIND_ADDRESS=0.0.0.0`. Only do this on a network you trust (behind a firewall or VPN); HTTPS setup comes later.

## First-run setup

The first time the admin signs in to Boshi's web app, it walks through setup: household name, family members, usage data, confirm. Before anything is created it checks that Medplum's publicly known default login (`admin@example.com` / `medplum_admin`) does **not** work on your server, and stops with instructions if it does.

That login only exists if Medplum first started without `BOSHI_ADMIN_EMAIL` and `BOSHI_ADMIN_PASSWORD` set (for example with another Compose file). Medplum reads them **only on its very first start**, so setting them afterwards changes nothing. On a server that has never been set up, the fix is to start again from empty: `docker compose down -v` (this deletes the server's data), set both values in `.env` (or run `./scripts/generate-env.sh`), then `docker compose up -d`. If the server already holds data you want to keep, change that account's password in Medplum's admin app instead.

## Accounts service (invites and password resets)

`accounts` is a small Boshi service (`services/accounts`, built from its Dockerfile by `docker compose up -d --build`). Household admins use it, from **Settings → People**, to invite someone, send an invite again, or reset a member's password. Each gives a one-time link to send by text or chat; nothing is emailed.

- Invite links work for **7 days**; a new-password link for **24 hours**. Making a new link stops the earlier ones working. Links can be used once.
- It is the only Boshi service that uses the super-admin client (`BOSHI_SETUP_CLIENT_ID` / `BOSHI_SETUP_CLIENT_SECRET`), because Medplum doesn't let a household admin make links for logins that work across households. Browsers never see that client: they call the service with their own sign-in, and it checks with Medplum that they are an admin of that household, and that the person belongs to it. It won't make a link for a login that is also in a household the admin doesn't run.
- Links point at `BOSHI_WEB_ORIGIN`, the address family members open Boshi at (default `http://localhost:5173`, the web app's development server). Set it in `.env` to the address your family's phones use. Links never take their address from the request.
- It listens on `BOSHI_ACCOUNTS_PORT` (default 8104), on `BOSHI_BIND_ADDRESS` only. The web app calls it at `/api/accounts`: in development, Vite's dev server forwards `/api` there (set `BOSHI_ACCOUNTS_PORT` in your shell too if you changed it), so no extra SSH tunnel is needed. A production web app will need the same `/api` forwarding from its web server.

To check it is running: `docker compose ps accounts` (should be healthy) and `docker compose logs accounts` (one line per request; no tokens, links or names are logged).

## Usage data

Boshi is designed to send anonymous usage data to help improve it, and never health data. It is on by default; the household admin can turn it off during setup or at any time in **Settings → Usage data**.

- **Sent:** which features are used, and how often; error reports, with no names or health details in them; the version of Boshi and of the server.
- **Never sent:** health information of any kind; names, birth dates, emails or photos; anything that identifies your family or your server, such as addresses or record numbers.

Nothing is sent yet: Boshi has no collector so far, and only stores the household's choice. A server-wide setting to turn usage data off for every household (planned: `BOSHI_USAGE_DATA=off` in `.env`) will come with the collector.

## Differences from Medplum's sample Compose file

- Exact image versions, never `latest`.
- Every password comes from `.env`; nothing secret is in `compose.yaml`.
- The database and cache are not reachable from outside Docker; only the app and API ports are published, and only on `BOSHI_BIND_ADDRESS` (this computer by default).
- The first admin login comes from `.env`, so Medplum's publicly known default login is never created.
- Public sign-up is off: a family server is invite-only.
- Uploaded documents and photos live in a Docker volume, so they survive updates. A one-off `binary-permissions` job makes the volume writable for Medplum (which runs as user 1000); Medplum's sample would fail to save uploads.
- A fixed signing key (made by `generate-env.sh`) signs links to uploaded files, so they keep working after a restart. Without it, Medplum makes a temporary key at every start.
- Medplum's admin app runs only with `--profile admin`.

## Upgrading

Don't change the image versions by hand: Medplum must be upgraded one minor version at a time, waiting for database migrations in between. New versions arrive as Boshi releases; a `boshi update` command will automate the steps.

## Your data

Two Docker volumes hold everything: `boshi_postgres-data` (the health record) and `boshi_binary-data` (uploaded files). `docker compose down` keeps them; `docker compose down -v` **deletes them**. Back both up before any upgrade.
