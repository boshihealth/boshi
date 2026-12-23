# deploy

Docker Compose for self-hosting Boshi Health: Medplum's published images (pinned version), Postgres, Valkey (a Redis-compatible cache), and, as they are built, Boshi's own services.

> **Status:** early. Today this runs the Medplum backbone only; Boshi's family web app and connector service are not built yet.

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
