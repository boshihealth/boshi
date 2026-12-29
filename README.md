<img src="website/logo.svg" alt="" width="72" height="72">

# Boshi Health

An open-source, FHIR-first family health record that you host yourself, built on Medplum.

One household, every member as a patient. Bring records in from patient portals, type in what portals leave out (dental, therapy, paper records), and keep it all on your own server. Everything is stored as FHIR R4, the standard format for health records, so a family can always take its record elsewhere.

> **Status:** early, but it runs. Expect rough edges, and keep the original of anything important. Boshi is for a home network or VPN, not the open internet. It isn't medical advice.

## What works

- **Household:** guided setup, invite links, and a separate login for each person
- **Records:** conditions, medications, allergies, visits and more, typed in or imported
- **Labs & Logs:** a chart for each lab test over time, and measurements you add yourself, such as weight
- **Documents:** upload, view and print
- **Care team:** the family's doctors, dentists and other providers
- **Patient portals:** sign in to Epic's test portal, bring records in, and update them every night
- **Your own copy:** import and export as FHIR files, and encrypted backup and restore

## What doesn't yet

- **Real patient portals:** built, but not tried with a real hospital. Only portals that use Epic's MyChart are supported.
- **Releases:** there are none yet. Once there are, `./boshi update` moves you to the newest one
- **Not started:** offline use, the mobile app, and summaries from wearables

## Try it

You need a computer with Docker (Compose v2) and about 2 GB of free memory.

1. [Quick start](deploy/README.md#quick-start): run Boshi and open it in a browser
2. [HTTPS](deploy/README.md#https): use it safely from your family's devices
3. [Back up](deploy/README.md#back-up): do this before you rely on it
4. [Register with Epic](deploy/EPIC.md): only if you want patient portals

## How it fits together

```mermaid
%%{init: {"themeVariables": {"fontSize": "22px"}, "flowchart": {"nodeSpacing": 12, "rankSpacing": 40, "padding": 6}}}%%
flowchart TB
  browser["Family's browsers"]
  subgraph server["Your server"]
    web["web<br/>(one address)"]
    connector["connector"]
    accounts["accounts"]
    backup["backup"]
    medplum["Medplum"]
    valkey[("Valkey")]
    stores[("Postgres<br/>and files")]
  end
  portals["Patient<br/>portals"]
  relay["Usage-data<br/>relay"]
  browser --> web
  web --> connector & medplum & accounts & backup
  connector --> medplum
  accounts --> medplum
  medplum --> valkey & stores
  backup --> stores
  connector --> portals
  accounts --> relay
```

| Part          | What it does                                            | What it can reach                                                                                  |
| ------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **web**       | Serves the app and passes requests on                   | Nothing by itself: requests carry the person's own sign-in                                         |
| **Medplum**   | Holds every record as FHIR, and checks who may see what | Postgres, uploaded files, and Valkey (a cache)                                                     |
| **accounts**  | Invites, password links, linked profiles, usage summary | **Everything in Medplum**, as super admin                                                          |
| **connector** | Signs in to portals and brings records in               | Health records and who they belong to, through a limited login in each household. It can't delete. |
| **backup**    | Makes encrypted backups when asked                      | **Everything Boshi stores**, secrets included. It has no port of its own.                          |

- **One address:** browsers only need `web`, so there is one port to open to your home network, or to put behind HTTPS or a VPN.
- **Portal tokens** are encrypted and kept apart from the records.
- **Portal plugins never get a Medplum login.** A plugin returns what it read, and the connector checks each record before saving it.
- **What leaves the server:** requests to the portals you connect, when you ask and every night; a daily [usage summary](#usage-data) unless it's off; a daily [check for a newer version](deploy/README.md#update-notice) on GitHub, unless it's off; and, when someone sets a password, the first five characters of its hash, which Medplum checks against Have I Been Pwned.

## Repository layout

```
apps/
  web/          family web app (React, @medplum/react)
  mobile/       one app for iOS and Android (not started)
services/
  accounts/     invite links, password resets, linked profiles
  backup/       encrypted backups from the web app
  connector/    patient-portal sync (SMART on FHIR, Epic first)
  bots/         Medplum bots, such as wearable summaries (not started)
  usage-relay/  receives anonymous usage data; run by us, not by households
packages/
  fhir-model/   Boshi's FHIR codes, addresses and helpers
  forms/        entry forms, and turning their answers into FHIR
  phr/          import and export as FHIR files
  usage/        the full list of what anonymous usage data may contain
deploy/         Docker Compose, setup guides, backup and restore scripts
website/        public home, privacy and terms pages
```

Medplum itself is not in this repository: Boshi Health runs on Medplum's published Docker images and npm packages at a pinned version.

## Development

Needs Node 26 (see `.nvmrc`); the npm that comes with it is all you need.

```sh
npm ci            # install dependencies
npm run check     # format check, lint, typecheck and tests (what CI runs)
```

The monorepo uses npm workspaces and Turborepo.

## Contributing

Problem reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Never include real health information, and report security problems by email to support@boshihealth.com, not in an issue.

## Usage data

Once a day, Boshi sends us a short anonymous summary of what was used, such as which main pages were opened and how often. It **never** includes health information, names, what you type, or which records you open. It is on by default and easy to turn off: in setup, in Settings, or for a whole server. [What is sent, and to whom](deploy/README.md#usage-data), is also on the Settings page, which shows admins the last summary.

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

"Medplum" is a trademark of Orangebot, Inc. Boshi Health is an independent project and is not affiliated with or endorsed by Medplum.
