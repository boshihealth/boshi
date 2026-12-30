# deploy

Docker Compose for self-hosting Boshi Health: Medplum's published images (pinned version), Postgres, Valkey (a Redis-compatible cache), and Boshi's own services.

> **Status:** early. This runs the Medplum backbone, Boshi's family web app, and its accounts, connector and backup services. Patient portals have been tried only with Epic's test portal and its made-up patients.

## Quick start

Needs Docker with Compose v2 and about 2 GB of free memory.

```sh
cd deploy
./scripts/generate-env.sh      # creates .env with strong random secrets; asks for your admin email,
                               # and whether your home network may open Boshi
                               # (run it again after updates: it only adds new values, never changes existing ones)
docker compose up -d --build   # first start takes a few minutes while Medplum sets up its database
docker compose ps              # wait until medplum-server, accounts, connector and web show "healthy"
```

Then open Boshi at http://localhost:8105 and sign in with the admin email you chose; the password is `BOSHI_ADMIN_PASSWORD` in `deploy/.env`. The first sign-in starts setup (below).

**The build stops with `EAI_AGAIN`, or can't find an address?** Some home routers only give out an IPv6 name server, which Docker's builds can't reach. Add `BOSHI_BUILD_NETWORK=host` to `deploy/.env`, then run `docker compose up -d --build` again.

Medplum's admin app is only for troubleshooting: `docker compose --profile admin up -d`, then http://localhost:3000.

## Settings

Everything is set in `deploy/.env`; `.env.example` explains each value. Prefer `generate-env.sh` over editing by hand, so every password is long and random.

If port 8105, 8103 or 3000 is already used on your computer, set `BOSHI_WEB_PORT`, `BOSHI_SERVER_PORT` or `BOSHI_APP_PORT` (and the matching `BOSHI_WEB_ORIGIN` / `BOSHI_SERVER_ORIGIN` / `BOSHI_APP_ORIGIN`).

## On your home network

Phones and computers on the same Wi-Fi can open Boshi with nothing installed. `generate-env.sh` asks about it; to turn it on later, or after this computer's address changed:

```sh
bash scripts/home-network.sh          # add an address or name if it can't find yours; --off turns it off
docker compose up -d
```

On any phone or computer on your network, type the server's address and the port into the browser. For example:

```
http://192.168.1.20:8105
```

The script prints yours. `192.168.1.20` is only an example: use your server's own address, and `8105` unless you changed `BOSHI_WEB_PORT`. Include the `http://`, so the browser doesn't try `https` or search for it instead. On a phone, you can then add Boshi to the home screen.

You don't need Tailscale or any other VPN for this.

- **Give this computer a fixed address** in your router ("DHCP reservation"), or the address can change.
- **It is plain `http`:** someone else on your Wi-Fi could read what is sent, passwords included. Only use it on a network you trust, with a password. Never forward the port on your router. For more protection, use [HTTPS](#https) at home too.
- **Only the web app is opened,** on `BOSHI_WEB_BIND_ADDRESS`. The other ports stay on this computer (`BOSHI_BIND_ADDRESS`). Docker opens it past firewalls like `ufw`.
- **Away from home,** add a VPN such as [Tailscale](#with-tailscale). Both addresses then work side by side, with the same logins: at home without the VPN, elsewhere with it. Each address has its own sign-in, and invites offer a link for either.
- **Two things need HTTPS:** connecting a patient portal, and setting or changing the backup passphrase (which you can also do on the server itself, at `http://localhost:8105`). See [HTTPS](#https). Portals already connected keep updating.

## HTTPS

You don't need this to use Boshi at home. Set it up for:

- **Patient portals:** real portals only send records back to an `https` address.
- **The backup passphrase:** browsers need `https` to set or change it from another device.
- **Privacy:** over plain `http`, anyone on the same network can read what your devices and Boshi send each other.

Boshi doesn't make certificates itself: something in front of it does, and passes requests on to port 8105.

Boshi is meant for your home network or a VPN. Don't open it to the internet.

### With Tailscale

[Tailscale](https://tailscale.com) is a VPN for your own devices. Boshi uses it for two things: **reaching Boshi away from home**, and **HTTPS**, for patient portals and the backup passphrase. Its `serve` command gives this computer an `https://` address that only your devices can reach, and renews the certificate for you. Every device that opens Boshi at that address needs the Tailscale app, signed in to your tailnet (your private Tailscale network). At home, devices can do without it: see [On your home network](#on-your-home-network).

1. In Tailscale's admin console, on the **DNS** page, turn on **MagicDNS** and **HTTPS Certificates**. The address of any computer you get a certificate for (here, only the one running Boshi) is then listed publicly and for good, so rename it first if its name says something private. The list shows only the name; it gives nobody access.
2. Check that nothing is served yet, then turn it on. It stays on after a restart.

   ```sh
   tailscale serve status
   sudo tailscale serve --bg 8105
   ```

   It prints your address, like `https://<computer>.<tailnet>.ts.net`. If `status` showed something already on port 443, add `--https=8443`; your address then ends in `:8443`.

3. In `deploy/.env`, set `BOSHI_WEB_ORIGIN` to that address, with no `/` at the end. Leave `BOSHI_BIND_ADDRESS` at `127.0.0.1`. If you had opened Boshi to your home network, run `bash scripts/home-network.sh` again, so that address goes on working next to this one.
4. `cd deploy && docker compose up -d --build`, then open the new address and sign in again.
5. If you use patient portals, add `<BOSHI_WEB_ORIGIN>/api/connector/callback` to the redirect addresses of your [app at Epic](EPIC.md).

To turn it off, run `sudo tailscale serve --https=443 off` (or your port) and set `BOSHI_WEB_ORIGIN` back. Never use `tailscale funnel` for Boshi: it opens the address to the whole internet.

### With your own domain name

Any reverse proxy with a certificate works, such as [Caddy](https://caddyserver.com). Point it at port 8105 and set `BOSHI_WEB_ORIGIN` to its address. It should keep the `Host` header (patient portals can't be connected without it) and set `X-Forwarded-Proto: https`; Caddy does both by default. To get a certificate without opening Boshi to the internet, use your DNS provider's "DNS challenge", and point the name at the computer's home or VPN address.

### Good to know

- **Documents won't open?** Run `docker compose up -d` again, so every service has the same `BOSHI_WEB_ORIGIN`.
- **Main address:** `BOSHI_WEB_ORIGIN` is where invite links point and patient portals send people back. Boshi also works at any other address that reaches it, except for connecting a portal. After changing it, make new invite links: earlier ones point at the old address.
- **Sign-in limits are shared.** Behind a proxy, Medplum sees every device as one address, so many sign-in attempts on one device can briefly block sign-in on the others.

## Web app

`web` serves Boshi's family web app (`apps/web`), built into a small nginx image (`docker compose up -d --build`). It runs as an unprivileged user, on a read-only file system, and forwards `/api/accounts/` to the accounts service, `/api/connector/` to the connector, `/api/backup/` to the backup service, and Medplum's API paths (`/fhir/`, `/auth/`, `/oauth2/`, `/admin/`, `/storage/`, …) to the Medplum server, so browsers only need the web app's address.

- **Address:** `BOSHI_WEB_PORT` (default 8105) on `BOSHI_WEB_BIND_ADDRESS` (default: `BOSHI_BIND_ADDRESS`). `BOSHI_WEB_ORIGIN` (default `http://localhost:8105`) is the main address; `BOSHI_HOME_ORIGIN`, if set, is the one for the home network. Invite and password links point there, and Medplum accepts calls from it.
- **Medplum's public address is the web app's.** Medplum's `MEDPLUM_BASE_URL` is `BOSHI_WEB_ORIGIN`, so the links it makes (signed file links, sign-in) come back through the web app. Changing `BOSHI_WEB_ORIGIN` needs `docker compose up -d`; anyone signed in signs in again. Port 8103 stays open on this computer for Boshi's own services and the admin app (`BOSHI_SERVER_ORIGIN`).
- **Staying signed in:** a device stays signed in until two weeks go by without opening Boshi there. On a device other people use, sign out from the settings menu when you're done. Changing your password signs you out on your other devices.
- **Medplum's own links** (password resets, the "sign in here" line in Medplum invite emails) also open the web app: Medplum's `appBaseUrl` is `BOSHI_WEB_ORIGIN`.
- **Security headers:** a Content-Security-Policy that allows only the app's own address, no framing, no Referer (links carry one-time secrets), and no sniffing of file types. Its log keeps no query strings, no set-password secrets and no client addresses.
- **Licences:** the open-source licences of everything bundled into the app are at `/licenses.txt`, linked from **Updates** in the settings (cog) menu.
- **Development:** `npm run dev` in `apps/web` still works on port 5173 and forwards the same paths, so it too needs only its own address. Documents open through the `web` service's address, so keep `web` running.

## First-run setup

The first time the admin signs in to Boshi's web app, it walks through setup: household name, family members, usage data, confirm. Before anything is created it checks that Medplum's publicly known default login (`admin@example.com` / `medplum_admin`) does **not** work on your server, and stops with instructions if it does.

That login only exists if Medplum first started without `BOSHI_ADMIN_EMAIL` and `BOSHI_ADMIN_PASSWORD` set (for example with another Compose file). Medplum reads them **only on its very first start**, so setting them afterwards changes nothing. On a server that has never been set up, the fix is to start again from empty: `docker compose down -v` (this deletes the server's data), set both values in `.env` (or run `./scripts/generate-env.sh`), then `docker compose up -d`. If the server already holds data you want to keep, change that account's password in Medplum's admin app instead.

### More than one household

One server can hold several households, such as two related families, or a made-up one for trying things out. **Add new household**, under Household in Settings, makes one. Whoever creates it is its admin and first member, with the same login, name and birth date. Each household has its own members, records, patient portals and people who can sign in, and **Switch household**, there or in the settings menu, moves between them. A backup covers them all.

Also under Household in Settings:

- **For someone else:** whoever set up the server can also add a household they won't be in, under **Add new household**. They get a link to send to its admin. If the link is lost, filling in the same household name and email again makes a new one.
- **Hand over household:** whoever set up a household can make another family member its admin, with a login of their own. Nothing changes until that person first opens the household; then the earlier admin's access ends. Whoever set up the server keeps their own login and still runs the server. If they have no household left, signing in starts setup again.
- **Delete household:** any of its admins can delete it for good, after typing its name: every record and file, its portal connections, and the logins used nowhere else. Backups made earlier still have it.

## Accounts service (invites, emails and password resets)

`accounts` is a small Boshi service (`services/accounts`, built from its Dockerfile by `docker compose up -d --build`). Household admins use it, from **Settings → Users**, to invite someone, send an invite again, change someone's email address, or reset their password. Invites and resets give a one-time link to send by text or chat; nothing is emailed.

- Invite links work for **7 days**; a new-password link for **24 hours**. Making a new link stops the earlier ones working. Links can be used once.
- It is the only Boshi service that uses the super-admin client (`BOSHI_SETUP_CLIENT_ID` / `BOSHI_SETUP_CLIENT_SECRET`), because Medplum doesn't let a household admin make links for logins that work across households. Browsers never see that client: they call the service with their own sign-in, and it checks with Medplum that they are an admin of that household, and that the person belongs to it. It won't change a login, or make a link for one, that is also in a household the admin doesn't run.
- When someone chooses a password, Medplum checks whether it has leaked before: it sends the first five characters of the password's SHA-1 hash to [Have I Been Pwned](https://haveibeenpwned.com/Passwords), never the password. That service sees your server's internet address. Medplum has no setting to turn this off, and without internet a new password can't be saved.
- Links point at `BOSHI_WEB_ORIGIN`, the address family members open Boshi at (default `http://localhost:8105`, the `web` service). Set it in `.env` to the address your family's phones use. Links never take their address from the request.
- It listens on `BOSHI_ACCOUNTS_PORT` (default 8104), on `BOSHI_BIND_ADDRESS` only. The web app calls it at `/api/accounts`: the `web` service forwards it there, and in development Vite's dev server does the same (set `BOSHI_ACCOUNTS_PORT` in your shell too if you changed it), so no extra SSH tunnel is needed.

To check it is running: `docker compose ps accounts` (should be healthy) and `docker compose logs accounts` (one line per request; no tokens, links or names are logged).

## Connector service (patient portals)

`connector` (`services/connector`) signs in to patient portals that use Epic's MyChart, and brings records in when someone chooses **Bring in records** under **Settings → Patient portals**. A household admin can do this for any family member; anyone else with their own login can connect, update and disconnect their own portal, and sees no one else's. Records from a portal can be hidden, but not edited or removed one by one: deleting a family member, in **Settings → Family**, deletes all of theirs.

There are two kinds of portal, each with its own client ID from Epic:

- **Epic's test portal** has only made-up patients. Connect it to a made-up family member. Boshi doesn't let test and real records mix in one person.
- **Real portals** are found by the name of a hospital or clinic, or a city. They need HTTPS (see above). They haven't been tried yet; start with the test portal.

To turn it on:

1. Register an app with Epic. [EPIC.md](EPIC.md) goes through it step by step. Epic can take from half an hour to a day to pass changes on.
2. Run `bash deploy/scripts/add-connector-settings.sh` and paste the app's **Non-Production Client ID** and, if you want real portals, its **Production Client ID**. It also makes the encryption key.
3. `cd deploy && docker compose up -d --build`

- **Staying signed in:** after a sign-in, Boshi makes a key for that one connection and asks the portal to accept it. If the portal does, new records go on coming in for as long as the person allowed on the portal's page. If not, the sign-in lasts about an hour, and new records come in after each new sign-in. `docker compose logs connector` (in `deploy`) says which it was.
- **Nightly updates:** connections that stay signed in update once a night, each at its own time between 08:00 and 10:00 UTC, which is night all over the mainland US. If the server was off, they catch up when it starts. If a portal isn't answering, Boshi tries twice more, an hour apart, then waits for the next night. If the portal has ended the sign-in, Boshi stops, and Home and Settings ask an admin, or the person whose portal it is, to sign in again. **Update every night** in **Settings → Patient portals** turns it off for one connection. A connection belongs to the household: it goes on even if the admin who made it leaves.
- **List of hospitals and clinics:** `services/connector/src/health-systems.json`, made from Epic's public list, so searches never leave your server. To refresh it, run `npm run update-health-systems -w @boshi/connector` and rebuild.
- **Portal tokens and keys** are encrypted (AES-256-GCM) in the `connector-data` volume, never in Medplum. The key is `BOSHI_CONNECTOR_KEY` in `.env`; without it the tokens can't be read, and everyone connects their portals again.
- **Limited login:** the first time an admin opens Boshi in a household (with portals set up on the server), the service makes itself a Medplum login there with that admin's rights. Until then, others are asked to have an admin open Boshi once. It can read, add and update health records, but not delete them, and can't reach logins, access policies or settings. In Medplum's admin app it is the client called "Boshi connector". The service never holds the super-admin client.
- **Port:** `BOSHI_CONNECTOR_PORT` (default 8106) on `BOSHI_BIND_ADDRESS`; browsers reach it at `/api/connector` through the `web` service.
- **Problems:** `docker compose logs connector` gives the reason a portal sign-in failed, without codes, tokens or names.

## Usage data

Once a day, Boshi sends a short anonymous summary for each household, to help improve it, and never health data. It is on by default. The household admin can turn it off during setup or at any time in **Settings → Usage data**, which also shows the last summary sent.

- **Sent:**
  - which main pages are opened, and how often
  - when something is added, but never what: for example, that something was added to the Summary, but not whether it was a medication or an allergy
  - which features are used in Settings
  - when Boshi has an error: what kind, and where in its code
  - the versions of Boshi and Medplum
  - a random ID for the household, made on your server and used for nothing else
- **Never sent:** health information of any kind; names, birth dates, emails or photos; what anyone types or searches for, or which records they open; your street address, record numbers, or anything else that says who you are.
- **How:** browsers only talk to your own server, where the `accounts` service adds up the counts. The night after a day Boshi was used, it sends the summary to our relay at `usage.boshihealth.com` ([services/usage-relay](../services/usage-relay)). The relay refuses anything not on the [list](../packages/usage/src/index.ts) and passes the rest to PostHog, our analytics vendor, without your internet address. Cloudflare, the vendor that runs the relay for us, sees that address when the summary arrives.
- **Turning it off** deletes the household's ID, and any counts not sent yet, from your server. Summaries already sent stay with PostHog for up to a year.
- **For the whole server:** put `BOSHI_USAGE_DATA=off` in `.env`, then run `docker compose up -d`. It wins over every household's choice.

## Differences from Medplum's sample Compose file

- Exact image versions, never `latest`.
- Every password comes from `.env`; nothing secret is in `compose.yaml`.
- The database and cache are not reachable from outside Docker; only the app and API ports are published, and only on `BOSHI_BIND_ADDRESS` (this computer by default).
- The first admin login comes from `.env`, so Medplum's publicly known default login is never created. It is only read on the very first start: after you change your email or password in Boshi (Settings → Users), the ones in `.env` no longer work, and nothing needs changing there.
- Public sign-up is off: a family server is invite-only.
- Uploaded documents and photos live in a Docker volume, so they survive updates. A one-off `binary-permissions` job makes the volume writable for Medplum (which runs as user 1000); Medplum's sample would fail to save uploads.
- A fixed signing key (made by `generate-env.sh`) signs links to uploaded files, so they keep working after a restart. Without it, Medplum makes a temporary key at every start.
- Medplum's admin app runs only with `--profile admin`; Medplum's links point at Boshi's web app instead.

## Upgrading

In Boshi's folder, on the computer that runs it:

```sh
./boshi update          # goes to the latest release; asks before it starts
./boshi update --check  # only says whether there is one
./boshi update 1.4.0    # goes to a release you choose
```

Boshi is off while it works, usually for several minutes. The command:

1. finds the release on GitHub, and stops if Boshi's own files were changed here
2. turns Boshi off and makes a [backup](#back-up) in `~/boshi-backups` (`--backup-to <folder>` for another place); if that fails, it starts Boshi again and stops
3. gets the release's code, adds any new settings it needs to `.env`, and builds it
4. takes Medplum through every minor version in between, waiting for each to finish moving its data
5. starts Boshi and checks that every part is healthy

It needs `git`, `curl` and [`age`](#back-up), no root (only the right to use Docker), and a copy of Boshi made with `git clone`. It leaves the code at the release itself, so git says "HEAD detached"; that's normal. Over SSH, run it in `tmux` or `screen`, so a dropped connection doesn't stop it.

- **If it stops partway,** it says why. Run it again to carry on, without a second backup. It also prints the exact commands for going back to the version you had, with the backup.
- **Don't change the image versions by hand.** Medplum can't skip a minor version, and its database can't go back to an earlier one. Going back always means restoring a backup.
- **To type `boshi update` in any folder,** run this once in Boshi's folder. If the command isn't found afterwards, sign in again, or add `~/.local/bin` to your `PATH`.

  ```sh
  mkdir -p ~/.local/bin && ln -s "$PWD/boshi" ~/.local/bin/boshi
  ```

### Update notice

About once a day the `accounts` service asks GitHub whether there is a newer release. If there is, household admins see a dot on the settings button, and what's new under **Updates** in its menu. **Check for updates** there asks right away. Phones and browsers never ask GitHub themselves.

GitHub sees your server's internet address, as with any request. Nothing about your household or server is sent. To turn the check off, put `BOSHI_UPDATE_CHECK=off` in `.env`, then run `docker compose up -d`. `./boshi update` still asks GitHub when you run it.

### For maintainers: making a release

- Boshi's version is `version` in the root `package.json`. The web app, the usage summary and the update check all read it; the other `package.json` files stay at `0.0.0`. Set it with `npm version <number> --no-git-tag-version`, which updates the lockfile too.
- The release's tag is `v` and that number, like `v1.4.0`, on a commit in `main`. `boshi update` refuses a tag that doesn't match. For a test version, tick **pre-release** on GitHub: nobody is told about it, but `./boshi update <version>` can go to it.
- When Medplum's version changes, update `medplum-versions.txt` as it says inside.
- `boshi update` can't move to a new major version of Postgres; it stops before changing anything.

## Your data

Three Docker volumes hold everything that matters: `boshi_postgres-data` (the health records), `boshi_binary-data` (uploaded files) and `boshi_connector-data` (portal connections). `docker compose down` keeps them; `docker compose down -v` **deletes them**.

### Back up

There are two ways. Both make the same kind of encrypted backup of everything, check that it can be read back, and leave Boshi running. Do it before every upgrade, and regularly in between.

**In the web app:** **Import & Export**, in the settings (cog) menu, makes one and downloads it to the device you're on. It shows only for the person who set up this server, because a backup covers every household on it. The first time, it asks you to choose a passphrase, or makes one for you. That needs [HTTPS](#https), or a browser on the server itself. The script below uses the same passphrase.

**On the server:**

```sh
bash deploy/scripts/backup.sh                  # saves to ~/boshi-backups
bash deploy/scripts/backup.sh /path/to/folder  # or anywhere else
```

This saves all three, plus your settings (`deploy/.env`), in a new dated folder.

Backups are encrypted with [age](https://age-encryption.org), a small free tool: `sudo apt install age` (Debian, Ubuntu) or `brew install age` (Mac). Version 1.3 or later is best; if your system's is older, get it from [age's releases](https://github.com/FiloSottile/age/releases). The first backup asks you to choose a passphrase. After that, backups need no typing.

- **Save the passphrase** in a password manager or on paper, not only on this computer. Without it, nobody can open your backups.
- **Make it long:** at least 16 characters, or five or six random words. Anyone who gets a backup can keep guessing. Press Enter without typing to have one made for you.
- **To change it,** use **Change passphrase** in the web app, which asks for the current one, or add `--new-passphrase` here, which doesn't. Earlier backups still need the earlier passphrase.
- **Without encryption:** add `--not-encrypted`. Anyone who gets that folder can read your family's records and every Boshi password.
- **Keep a copy off this computer,** or a broken disk takes the backup with it.
- **To back up every night,** make one backup yourself first, to set the passphrase. Then run `crontab -e` and add a line like this one, with your own paths. Old backups are never deleted for you, so clear them out now and then.

  ```
  15 3 * * * bash /path/to/boshi/deploy/scripts/backup.sh /path/to/folder
  ```

The web app's backups are made by the `backup` service (`services/backup`). It can read everything Boshi keeps, `.env` included, but can't change those files. The one folder here it can change is `backup-key`, for setting the passphrase. It sees the passphrase only while you set or change it, and doesn't save or log it. It has no port on this computer, and the backups it makes are always encrypted. A finished backup is deleted from the server after an hour. `docker compose logs backup` (in `deploy`) says why one failed.

### Restore

```sh
bash deploy/scripts/restore.sh ~/boshi-backups/boshi-backup-<date>-<time>
```

For a backup downloaded from the web app, copy the `.tar` file to the server and give its path instead.

This **replaces everything Boshi has now**. It asks for the backup's passphrase, checks the backup, asks you to type `restore`, and saves a backup of the current data to `~/boshi-backups` before it changes anything. Boshi is off for a few minutes. If the backup fails to load, the current records stay as they were.

- **On a new computer:** get the same version of this repository, install Docker, and run the command above _instead of_ `generate-env.sh`. The settings come from the backup, and later backups there use the same passphrase. If the new computer has another address, change `BOSHI_WEB_ORIGIN` in `.env` afterwards and run `docker compose up -d`.
- **Same version only:** a backup goes back into the Medplum version it came from. Restore first, then upgrade.
- **An existing `.env` is never changed.** If it doesn't match the backup, the script stops and says what to do.
- **If the current data is too broken to back up,** add `--skip-backup`.
