# deploy

Docker Compose for self-hosting Boshi Health: Medplum's published images (pinned version), Postgres, Valkey (a Redis-compatible cache), and, as they are built, Boshi's own services.

> **Status:** early. Today this runs the Medplum backbone, Boshi's family web app, its accounts service, and a first version of the connector service, which can sign in to Epic's test portal and bring in records (Epic's made-up test patients only so far).

## Quick start

Needs Docker with Compose v2 and about 2 GB of free memory.

```sh
cd deploy
./scripts/generate-env.sh      # creates .env with strong random secrets; asks for your admin email
                               # (run it again after updates: it only adds new values, never changes existing ones)
docker compose up -d --build   # first start takes a few minutes while Medplum sets up its database
docker compose ps              # wait until medplum-server, accounts, connector and web show "healthy"
```

Then open Boshi at http://localhost:8105 and sign in with the admin email you chose; the password is `BOSHI_ADMIN_PASSWORD` in `deploy/.env`. The first sign-in starts setup (below).

Medplum's admin app is only for troubleshooting: `docker compose --profile admin up -d`, then http://localhost:3000.

## Settings

Everything is set in `deploy/.env`; `.env.example` explains each value. Prefer `generate-env.sh` over editing by hand, so every password is long and random.

If port 8105, 8103 or 3000 is already used on your computer, set `BOSHI_WEB_PORT`, `BOSHI_SERVER_PORT` or `BOSHI_APP_PORT` (and the matching `BOSHI_WEB_ORIGIN` / `BOSHI_SERVER_ORIGIN` / `BOSHI_APP_ORIGIN`).

Browsers only need one address: `BOSHI_WEB_ORIGIN`. To reach Boshi from other devices on your network, set it to the address you type in the browser, and `BOSHI_BIND_ADDRESS=0.0.0.0`. Through an SSH tunnel, forward that one port (8105). Only do this on a network you trust (behind a firewall or VPN); HTTPS setup comes later.

## Web app

`web` serves Boshi's family web app (`apps/web`), built into a small nginx image (`docker compose up -d --build`). It runs as an unprivileged user, on a read-only file system, and forwards `/api/accounts/` to the accounts service, `/api/connector/` to the connector, and Medplum's API paths (`/fhir/`, `/auth/`, `/oauth2/`, `/admin/`, `/storage/`, …) to the Medplum server, so browsers only need the web app's address.

- **Address:** `BOSHI_WEB_PORT` (default 8105) on `BOSHI_BIND_ADDRESS`. `BOSHI_WEB_ORIGIN` (default `http://localhost:8105`) is the address family members type; invite and password links point there, and Medplum accepts calls from it.
- **Medplum's public address is the web app's.** Medplum's `MEDPLUM_BASE_URL` is `BOSHI_WEB_ORIGIN`, so the links it makes (signed file links, sign-in) come back through the web app. Changing `BOSHI_WEB_ORIGIN` needs `docker compose up -d`; anyone signed in signs in again. Port 8103 stays open on this computer for Boshi's own services and the admin app (`BOSHI_SERVER_ORIGIN`).
- **Medplum's own links** (password resets, the "sign in here" line in Medplum invite emails) also open the web app: Medplum's `appBaseUrl` is `BOSHI_WEB_ORIGIN`.
- **Security headers:** a Content-Security-Policy that allows only the app's own address, no framing, no Referer (links carry one-time secrets), and no sniffing of file types. Its log keeps no query strings, no set-password secrets and no client addresses.
- **Licences:** the open-source licences of everything bundled into the app are at `/licenses.txt`, linked from **Settings → About this server**.
- **Development:** `npm run dev` in `apps/web` still works on port 5173 and forwards the same paths, so it too needs only its own address. Documents open through the `web` service's address, so keep `web` running.

## First-run setup

The first time the admin signs in to Boshi's web app, it walks through setup: household name, family members, usage data, confirm. Before anything is created it checks that Medplum's publicly known default login (`admin@example.com` / `medplum_admin`) does **not** work on your server, and stops with instructions if it does.

That login only exists if Medplum first started without `BOSHI_ADMIN_EMAIL` and `BOSHI_ADMIN_PASSWORD` set (for example with another Compose file). Medplum reads them **only on its very first start**, so setting them afterwards changes nothing. On a server that has never been set up, the fix is to start again from empty: `docker compose down -v` (this deletes the server's data), set both values in `.env` (or run `./scripts/generate-env.sh`), then `docker compose up -d`. If the server already holds data you want to keep, change that account's password in Medplum's admin app instead.

## Accounts service (invites and password resets)

`accounts` is a small Boshi service (`services/accounts`, built from its Dockerfile by `docker compose up -d --build`). Household admins use it, from **Settings → People**, to invite someone, send an invite again, or reset a member's password. Each gives a one-time link to send by text or chat; nothing is emailed.

- Invite links work for **7 days**; a new-password link for **24 hours**. Making a new link stops the earlier ones working. Links can be used once.
- It is the only Boshi service that uses the super-admin client (`BOSHI_SETUP_CLIENT_ID` / `BOSHI_SETUP_CLIENT_SECRET`), because Medplum doesn't let a household admin make links for logins that work across households. Browsers never see that client: they call the service with their own sign-in, and it checks with Medplum that they are an admin of that household, and that the person belongs to it. It won't make a link for a login that is also in a household the admin doesn't run.
- Links point at `BOSHI_WEB_ORIGIN`, the address family members open Boshi at (default `http://localhost:8105`, the `web` service). Set it in `.env` to the address your family's phones use. Links never take their address from the request.
- It listens on `BOSHI_ACCOUNTS_PORT` (default 8104), on `BOSHI_BIND_ADDRESS` only. The web app calls it at `/api/accounts`: the `web` service forwards it there, and in development Vite's dev server does the same (set `BOSHI_ACCOUNTS_PORT` in your shell too if you changed it), so no extra SSH tunnel is needed.

To check it is running: `docker compose ps accounts` (should be healthy) and `docker compose logs accounts` (one line per request; no tokens, links or names are logged).

## Connector service (patient portals)

`connector` (`services/connector`) signs in to patient portals. Today it connects to Epic's public sandbox, which has only made-up patients, and brings records in when a household admin chooses **Bring in records** under **Settings → Patient portals**. Use a made-up family member for this: records from a portal can be hidden, but not edited or removed. After the first time, new records come in after each sign-in to the portal: Epic's sign-in lasts about an hour, so Boshi can't fetch them on its own later.

To turn it on:

1. Register an app at <https://fhir.epic.com> with the redirect address `<BOSHI_WEB_ORIGIN>/api/connector/callback` (`http://localhost:8105/api/connector/callback` by default), as a public client.
2. Run `bash deploy/scripts/add-connector-settings.sh` and paste the app's **Non-Production Client ID** when asked. It also makes the encryption key.
3. `cd deploy && docker compose up -d --build`

- **Portal tokens** are encrypted (AES-256-GCM) in the `connector-data` volume, never in Medplum. The key is `BOSHI_CONNECTOR_KEY` in `.env`; without it the tokens can't be read, and everyone connects their portals again.
- **Limited login:** the first time an admin connects a portal in a household, the service makes itself a Medplum login there with that admin's rights. It can read, add and update health records, but not delete them, and can't reach logins, access policies or settings. In Medplum's admin app it is the client called "Boshi connector". The service never holds the super-admin client.
- **Port:** `BOSHI_CONNECTOR_PORT` (default 8106) on `BOSHI_BIND_ADDRESS`; browsers reach it at `/api/connector` through the `web` service.
- **Problems:** `docker compose logs connector` gives the reason a portal sign-in failed, without codes, tokens or names.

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
- Medplum's admin app runs only with `--profile admin`; Medplum's links point at Boshi's web app instead.

## Upgrading

Don't change the image versions by hand: Medplum must be upgraded one minor version at a time, waiting for database migrations in between. New versions arrive as Boshi releases; a `boshi update` command will automate the steps. [Back up](#back-up) first.

## Your data

Three Docker volumes hold everything: `boshi_postgres-data` (the health records), `boshi_binary-data` (uploaded files) and `boshi_connector-data` (portal connections). `docker compose down` keeps them; `docker compose down -v` **deletes them**.

### Back up

```sh
bash deploy/scripts/backup.sh                  # saves to ~/boshi-backups
bash deploy/scripts/backup.sh /path/to/folder  # or anywhere else
```

This saves all three, plus your settings (`deploy/.env`), in a new dated folder, and checks that it can be read back. Boshi keeps running. Do it before every upgrade, and regularly in between.

- **Keep it private.** It holds your family's health records and every Boshi password, and it is **not encrypted**. Put it on an encrypted disk, or encrypt the folder yourself.
- **Keep a copy off this computer,** or a broken disk takes the backup with it.
- **To back up every night,** run `crontab -e` and add a line like this one, with your own paths. Old backups are never deleted for you, so clear them out now and then.

  ```
  15 3 * * * bash /path/to/boshi/deploy/scripts/backup.sh /path/to/folder
  ```

### Restore

```sh
bash deploy/scripts/restore.sh ~/boshi-backups/boshi-backup-<date>-<time>
```

This **replaces everything Boshi has now**. It checks the backup, asks you to type `restore`, and saves a backup of the current data to `~/boshi-backups` before it changes anything. Boshi is off for a few minutes. If the backup fails to load, the current records stay as they were.

- **On a new computer:** get the same version of this repository, install Docker, and run the command above _instead of_ `generate-env.sh`. The settings come from the backup. If the new computer has another address, change `BOSHI_WEB_ORIGIN` in `.env` afterwards and run `docker compose up -d`.
- **Same version only:** a backup goes back into the Medplum version it came from. Restore first, then upgrade.
- **An existing `.env` is never changed.** If it doesn't match the backup, the script stops and says what to do.
- **If the current data is too broken to back up,** add `--skip-backup`.
