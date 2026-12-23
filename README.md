# Boshi Health

An open-source, FHIR-first family health record, built on Medplum.

One household, every member as a patient. Records are pulled from patient portals, typed in where portals fall short (dental, therapy, paper records), and summarised from wearables. Everything is stored as FHIR R4, so a family can always take its record elsewhere.

> **Status:** early design. Nothing here runs yet.

## Repository layout

```
apps/
  web/          family web app (React, @medplum/react)
  mobile/       one app for iOS and Android (React Native / Expo)
services/
  connector/    patient-portal sync (SMART on FHIR, Epic first)
  bots/         Medplum bots (Questionnaires → FHIR, daily wearable summaries)
packages/
  fhir-model/   shared FHIR types, profiles, value sets
deploy/         docker compose for self-hosters
```

Medplum itself is not in this repository: Boshi Health runs on Medplum's published Docker images and npm packages at a pinned version.

## Development

Needs Node 26 (see `.nvmrc`); the npm that comes with it is all you need.

```sh
npm ci            # install dependencies
npm run check     # format check, lint, typecheck and tests (what CI runs)
```

The monorepo uses npm workspaces and Turborepo. To run Boshi itself, see [deploy/README.md](deploy/README.md).

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

"Medplum" is a trademark of Orangebot, Inc. Boshi Health is an independent project and is not affiliated with or endorsed by Medplum.
