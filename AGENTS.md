# Boshi Health: notes for coding agents

This file is for any AI coding agent working in this repository. Claude Code reads it through `CLAUDE.md`, which only imports this file.

This repository holds **code only**. All project documents (PRD and design, ADRs, handoffs, research, brand notes) live in the project's Obsidian vault, in `Projects/Boshi Health/`. Read the relevant notes there before planning work. The exact path of the vault on each machine is in `AGENTS.local.md` (not committed); if it is missing, use a vault connection or ask.

Key notes in the vault:

- `PRD.md`: product requirements **and** technical design (architecture, data model, tooling). It is the design doc.
- `ADR/`: one note per decision
- `HANDOFF-design-doc.md`: background on the decisions made so far
- `Dev Setup.md`: repo layout and two-machine workflow

## Rules

- **The repository will become public.** Never commit secrets, real health data, or details of any personal server or home network.
- **Never read `.env` files or print tokens.** Commit `*.example` files with placeholders; the maintainer fills in real values.
- **Depend on Medplum, don't fork it.** Use its published Docker images and npm packages at a pinned version. Write "built on Medplum" in plain text only; never use the name in our product name or logo.
- **Licences:** keep `NOTICE` in place (Apache 2.0 requires forks to carry it).
  - Code copied from Mere Medical (MIT) keeps Mere's copyright and permission notice in the header of each copied file, and gets a line in `NOTICE`.
  - Medplum: we only depend on its images and npm packages, so nothing is owed while the repo holds source alone. Any build we ship that bundles Medplum code (e.g. a web app image) must include Medplum's LICENSE (and NOTICE, if it has one) with the other third-party licences.
  - Never copy code from GPL projects (Fasten OnPrem, YourPHR); ideas only.
- **Connector plugins never get Medplum credentials.** A plugin returns records to the connector service, which checks them against the permissions a parent approved and writes them itself.
- **Git:** edit files and explain; the maintainer commits and pushes.
- Explain decisions briefly, with trade-offs. Prefer the latest stable versions, and check current docs rather than relying on memory.

## Commands

Node 26 (see `.nvmrc`) and the npm that ships with it. Run from the repo root:

- `npm ci`: install exactly what `package-lock.json` lists
- `npm run check`: everything CI runs (format check, lint, typecheck, tests); run it before saying work is done
- `npm run format`: fix formatting with Prettier
- `npm test -w @boshi/fhir-model`: one package's tests

## Code conventions

- TypeScript everywhere, strict. Only erasable syntax (no `enum`, `namespace` or parameter properties), so Node 26 and Vite run `.ts` files directly; import local files with their `.ts` extension.
- Shared internal packages (`packages/*`) ship as TypeScript source with no build step.
- Tests sit next to the code as `*.test.ts` (Vitest).
- Boshi's own FHIR URLs, codes and identifier helpers live in `@boshi/fhir-model`; never hard-code them elsewhere.
