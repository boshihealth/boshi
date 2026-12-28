# Usage-data relay

A small Cloudflare Worker at `usage.boshihealth.com`. Boshi servers send it one anonymous summary per household per day. It refuses anything that isn't on the list in [`@boshi/usage`](../../packages/usage/src/index.ts) and passes the rest to PostHog, without the sender's internet address. It stores and logs nothing.

**Households don't need this.** It is run once, by Boshi's makers. See [what is sent, and how to turn it off](../../deploy/README.md#usage-data).

## Set up

1. **PostHog:** create an organization with **EU** hosting, and a project.
   - In the project's settings, set **IP data capture configuration** to discard.
   - Copy the project's key (it starts with `phc_`).
   - Skip the steps for adding PostHog's code to an app: Boshi uses none of it.
2. **Cloudflare:** the domain has to be in this Cloudflare account. From this folder:

   ```sh
   npx wrangler@4.177.0 login
   npx wrangler@4.177.0 secret put POSTHOG_KEY   # paste the key; the first time, say yes to a new Worker
   npm run deploy
   ```

3. **Check:** this answers `400`, which means the relay is there and refuses what isn't a summary.

   ```sh
   curl -i -X POST https://usage.boshihealth.com/v1/daily -d '{}'
   ```

   It doesn't check the key. PostHog can answer "OK" to a key that matches no project and store nothing, so **Last sent** in Boshi isn't proof either. After the first real summary, look for its events in PostHog under **Activity**. If there are none, check that the project is in the EU (`eu.posthog.com`), then save the key again.

## What arrives in PostHog

| Event              | Properties               | Use                                                        |
| ------------------ | ------------------------ | ---------------------------------------------------------- |
| `household active` |                          | One per household per day of use. Count unique users in it |
| `feature used`     | `feature`, `count`       | Sum `count`, broken down by `feature`                      |
| `app error`        | `type`, `place`, `count` | Where Boshi breaks                                         |

Each also has `boshi_version` and `medplum_version`.

**Activity** doesn't show the properties at first: open an event to see them, or add `feature` and `count` under **Configure columns**. Events are dated noon UTC on the day they are about, not when they were sent.

## Changing what is sent

Change the list in `@boshi/usage`, the privacy page, `deploy/README.md` and the words in the web app together. Deploy the relay before releasing Boshi: it refuses a summary with a feature it doesn't know.
