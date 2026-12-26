# Contributing to Boshi Health

Thank you for helping. Boshi is an early project with one maintainer, so replies can take a while.

## Never share health information

Issues and pull requests are public. Before you post a screenshot, log or file, check that it has no real health records, names, server addresses, passwords or Epic client IDs. Use made-up people instead.

## Report a problem or suggest something

[Open an issue](https://github.com/boshihealth/boshi/issues). For a problem, say what you did, what you expected and what happened, with your browser and device.

**Security problems:** please don't open an issue. Email support@boshihealth.com, so it can be fixed before it is public.

## Change the code

For anything bigger than a small fix, open an issue first, so you don't spend time on something that won't fit.

1. Fork the repository and make a branch.
2. Install Node 26 (see `.nvmrc`), then run `npm ci`.
3. Make the change, with tests next to the code (`*.test.ts`).
4. Run `npm run check`. It runs the same format, lint, type and test checks as CI.
5. Open a pull request that says what changed and why.

To run Boshi itself, see [deploy/README.md](deploy/README.md). [AGENTS.md](AGENTS.md) has the code conventions, for people as well as coding agents. It mentions planning notes that aren't public; if you need something from them, ask in an issue.

## Licences

Boshi is under the [Apache License 2.0](LICENSE), and so is anything you contribute. If you copy code from another project, say so in the pull request. Code under the GPL can't be used here.
