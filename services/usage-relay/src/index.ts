// Boshi's usage-data relay (ADR-021): a small Cloudflare Worker at usage.boshihealth.com. Boshi
// servers send it one summary per household per day. It refuses anything that isn't exactly what
// @boshi/usage allows, and passes the rest to PostHog in a request of its own, so PostHog never
// sees where a summary came from. It stores and logs nothing.
import { MAX_SUMMARY_BYTES, parseSummary, type DailySummary } from '@boshi/usage';

export interface Env {
  /** PostHog's address, from wrangler.jsonc. */
  POSTHOG_HOST: string;
  /** PostHog's project key: a Worker secret, never in the repository. */
  POSTHOG_KEY: string;
  /** Slows down anyone flooding the relay with made-up summaries. */
  LIMITER: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
}

const DAY_MS = 24 * 60 * 60_000;
/** A server tries for a week after a day ends, so nothing older is real. */
const OLDEST_MS = 9 * DAY_MS;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== '/v1/daily') {
      return answer(404);
    }
    if (request.method !== 'POST') {
      return answer(405);
    }
    // One limit for everyone: keeping one per sender would mean using their address.
    if (!(await env.LIMITER.limit({ key: 'all' })).success) {
      return answer(429);
    }
    const summary = await readSummary(request);
    if (!summary) {
      return answer(400);
    }
    let response;
    try {
      response = await fetch(`${env.POSTHOG_HOST}/batch/`, {
        method: 'POST',
        // Made here from scratch: nothing from the household's own request is passed on.
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ api_key: env.POSTHOG_KEY, batch: await eventsOf(summary) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return answer(502);
    }
    return answer(response.ok ? 204 : 502);
  },
};

function answer(status: number): Response {
  return new Response(null, { status, headers: { 'cache-control': 'no-store' } });
}

async function readSummary(request: Request): Promise<DailySummary | undefined> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_SUMMARY_BYTES) {
    return undefined;
  }
  let summary;
  try {
    const text = await request.text();
    summary = text.length <= MAX_SUMMARY_BYTES ? parseSummary(JSON.parse(text)) : undefined;
  } catch {
    return undefined;
  }
  const age = summary ? Date.now() - Date.parse(`${summary.day}T00:00:00Z`) : NaN;
  // The day has to be over, and recent.
  return age >= DAY_MS && age <= OLDEST_MS ? summary : undefined;
}

interface PostHogEvent {
  event: string;
  uuid: string;
  distinct_id: string;
  timestamp: string;
  properties: Record<string, string | number | boolean>;
}

/** One event saying the household used Boshi that day, and one for each feature and error. */
export async function eventsOf(summary: DailySummary): Promise<PostHogEvent[]> {
  const event = async (name: string, properties: Record<string, string | number>, key = '') => ({
    event: name,
    // The same summary sent twice (its answer got lost) makes the same events, not more of them.
    uuid: await uuidOf([summary.household, summary.day, name, key].join(' ')),
    distinct_id: summary.household,
    timestamp: `${summary.day}T12:00:00Z`,
    properties: {
      ...properties,
      boshi_version: summary.boshiVersion,
      medplum_version: summary.medplumVersion,
      // No profile of the household, and no looking up a place from an internet address.
      $process_person_profile: false,
      $geoip_disable: true,
    },
  });
  return Promise.all([
    event('household active', {}),
    ...Object.entries(summary.features).map(([feature, count]) =>
      event('feature used', { feature, count }, feature),
    ),
    ...summary.errors.map(({ type, place, count }) =>
      event('app error', { type, place, count }, `${type} ${place}`),
    ),
  ]);
}

/** A UUID that is always the same for the same text. */
async function uuidOf(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const bytes = new Uint8Array(hash).slice(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
