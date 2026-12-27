import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isNewer, UpdateCheck, type UpdateCheckOptions } from './updates.ts';

const HOUR = 60 * 60_000;

async function setUp(options: Partial<UpdateCheckOptions> = {}) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const state = {
    now: Date.parse('2026-12-27T12:00:00Z'),
    answer: (): Response => Response.json([{ tag_name: 'v0.2.0', body: 'New things' }]),
  };
  const all: UpdateCheckOptions = {
    dataDir: await mkdtemp(join(tmpdir(), 'boshi-updates-')),
    enabled: true,
    currentVersion: '0.1.0',
    releasesUrl: 'https://releases.example',
    now: () => state.now,
    fetch: (url, init) => {
      requests.push({ url: url instanceof Request ? url.url : String(url), init });
      return Promise.resolve().then(state.answer);
    },
    ...options,
  };
  return { check: new UpdateCheck(all), again: () => new UpdateCheck(all), state, requests };
}

describe('isNewer', () => {
  it('compares numbers, not text', () => {
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('1.2.3', '2.0.0')).toBe(false);
  });
});

describe('UpdateCheck', () => {
  it('asks once a day, also across restarts, and says nothing about the server', async () => {
    const { check, again, state, requests } = await setUp();
    await check.checkDue();
    await check.checkDue();
    await again().checkDue();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://releases.example?per_page=30');
    expect(requests[0]?.init?.headers).toEqual({
      accept: 'application/vnd.github+json',
      'user-agent': 'update-check',
    });
    const release = {
      version: '0.2.0',
      notes: 'New things',
      url: 'https://github.com/boshihealth/boshi/releases/tag/v0.2.0',
    };
    expect(await again().status()).toEqual({
      enabled: true,
      current: '0.1.0',
      checkedAt: '2026-12-27T12:00:00.000Z',
      newer: release,
      releases: [release],
    });
    state.now += 24 * HOUR;
    await check.checkDue();
    expect(requests).toHaveLength(2);
  });

  it('never asks when it is turned off', async () => {
    const { check, requests } = await setUp({ enabled: false });
    await check.checkDue();
    expect(await check.checkNow()).toEqual({
      enabled: false,
      current: '0.1.0',
      releases: [],
      reached: false,
    });
    expect(requests).toHaveLength(0);
  });

  it('stays quiet when there are no releases, or none newer', async () => {
    const { check, state } = await setUp();
    state.answer = () => Response.json([]);
    expect(await check.checkNow()).toEqual({
      enabled: true,
      current: '0.1.0',
      checkedAt: '2026-12-27T12:00:00.000Z',
      releases: [],
      reached: true,
    });
    state.now += HOUR;
    state.answer = () => Response.json([{ tag_name: 'v0.1.0' }]);
    const { newer, releases } = await check.checkNow();
    expect(newer).toBeUndefined();
    expect(releases.map((r) => r.version)).toEqual(['0.1.0']);
  });

  it('keeps the last answer without internet, and tries again after four hours', async () => {
    const { check, state, requests } = await setUp();
    await check.checkDue();
    state.now += 24 * HOUR;
    state.answer = () => {
      throw new Error('offline');
    };
    const now = await check.checkNow();
    expect(now.reached).toBe(false);
    expect(now.newer?.version).toBe('0.2.0');
    await check.checkDue();
    expect(requests).toHaveLength(2);
    state.now += 4 * HOUR;
    await check.checkDue();
    expect(requests).toHaveLength(3);
  });

  it('lists versions newest first, without pre-releases, drafts and odd tags', async () => {
    const { check, state } = await setUp();
    state.answer = () =>
      Response.json([
        { tag_name: 'v0.9.0' },
        { tag_name: 'v9.0.0', prerelease: true },
        { tag_name: 'v9.0.0', draft: true },
        { tag_name: 'v9.0.0-beta.1' },
        { tag_name: 'v9.0.0"><script>' },
        'v9.0.0',
        null,
        { tag_name: 'v0.10.0' },
        { tag_name: 'v0.1.0' },
      ]);
    const { newer, releases } = await check.checkNow();
    expect(newer?.version).toBe('0.10.0');
    expect(releases.map((r) => r.version)).toEqual(['0.10.0', '0.9.0', '0.1.0']);
  });

  it('ignores answers that make no sense', async () => {
    const { check, state } = await setUp();
    for (const answer of [{ tag_name: 'v9.0.0' }, 'v9.0.0', null]) {
      state.answer = () => Response.json(answer);
      const { reached, newer } = await check.checkNow();
      expect({ reached, newer }).toEqual({ reached: false, newer: undefined });
    }
  });

  it('keeps notes short, without hidden characters, and never takes a link from them', async () => {
    const { check, state } = await setUp();
    state.answer = () =>
      Response.json([
        {
          tag_name: 'v0.2.0',
          html_url: 'https://elsewhere.example',
          body: `One\r\nTwo‮\u0007${'x'.repeat(9000)}`,
        },
      ]);
    const { newer } = await check.checkNow();
    expect(newer?.notes.startsWith('One\nTwox')).toBe(true);
    expect(newer?.notes.length).toBeLessThan(4010);
    expect(newer?.url).toBe('https://github.com/boshihealth/boshi/releases/tag/v0.2.0');
  });
});
