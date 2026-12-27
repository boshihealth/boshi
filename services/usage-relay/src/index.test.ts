import type { DailySummary } from '@boshi/usage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import relay, { eventsOf, type Env } from './index.ts';

const summary: DailySummary = {
  format: 1,
  household: '3f0e8a52-6c1b-4d9e-8a77-0b1c2d3e4f50',
  day: '2026-12-26',
  boshiVersion: '0.1.0',
  medplumVersion: '5.3.1',
  features: { 'page.home': 3 },
  errors: [{ type: 'TypeError', place: 'index-DCJZr7Dw.js:12:3456', count: 2 }],
};

let allowed: boolean;
const env: Env = {
  POSTHOG_HOST: 'https://posthog.example.test',
  POSTHOG_KEY: 'test-key',
  LIMITER: { limit: () => Promise.resolve({ success: allowed }) },
};
const posthog = vi.fn<typeof fetch>();

beforeEach(() => {
  allowed = true;
  vi.useFakeTimers({ now: Date.parse('2026-12-27T03:00:00Z') });
  posthog.mockReset().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', posthog);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const send = (body: unknown, path = '/v1/daily') =>
  relay.fetch(
    new Request(`https://usage.example.test${path}`, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'janes-server' },
    }),
    env,
  );

describe('usage relay', () => {
  it('passes a summary on, without anything about who sent it', async () => {
    expect((await send(summary)).status).toBe(204);
    expect(posthog).toHaveBeenCalledOnce();
    const [url, init] = posthog.mock.calls[0] ?? [];
    expect(url).toBe('https://posthog.example.test/batch/');
    expect(init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.stringify(init)).not.toMatch(/203\.0\.113\.7|janes-server/);
    const body = JSON.parse(init?.body as string) as { api_key: string; batch: unknown[] };
    expect(body.api_key).toBe('test-key');
    expect(body.batch).toEqual(await eventsOf(summary));
  });

  it('makes the same events, with the same IDs, when a summary comes twice', async () => {
    const events = await eventsOf(summary);
    expect(events.map((e) => [e.event, e.properties.feature ?? e.properties.type])).toEqual([
      ['household active', undefined],
      ['feature used', 'page.home'],
      ['app error', 'TypeError'],
    ]);
    expect(new Set(events.map((e) => e.uuid)).size).toBe(3);
    expect(events.every((e) => e.properties.$process_person_profile === false)).toBe(true);
    expect(await eventsOf(summary)).toEqual(events);
  });

  it('refuses everything else, and passes none of it on', async () => {
    expect((await send({ ...summary, name: 'Jane' })).status).toBe(400);
    expect((await send('{')).status).toBe(400);
    expect((await send(JSON.stringify(summary) + ' '.repeat(9000))).status).toBe(400);
    expect((await send({ ...summary, day: '2026-12-27' })).status).toBe(400); // Not over yet.
    expect((await send({ ...summary, day: '2026-12-01' })).status).toBe(400);
    expect((await send(summary, '/')).status).toBe(404);
    const get = await relay.fetch(new Request('https://usage.example.test/v1/daily'), env);
    expect(get.status).toBe(405);
    allowed = false;
    expect((await send(summary)).status).toBe(429);
    expect(posthog).not.toHaveBeenCalled();
  });

  it('says so when PostHog did not take it, so the server tries again', async () => {
    posthog.mockResolvedValueOnce(new Response('', { status: 401 }));
    expect((await send(summary)).status).toBe(502);
    posthog.mockRejectedValueOnce(new Error('down'));
    expect((await send(summary)).status).toBe(502);
  });
});
