import { usageDataExtension } from '@boshi/fhir-model';
import type { DailySummary } from '@boshi/usage';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FakeMedplum } from './fake-medplum.ts';
import { Usage, type UsageOptions } from './usage.ts';

const HOUR = 60 * 60_000;
const home = { features: { 'page.home': 1 }, errors: [] };

async function start() {
  const medplum = new FakeMedplum();
  const choose = (on: boolean) =>
    medplum.put({ resourceType: 'Project', id: 'doe', extension: [usageDataExtension(on)] });
  choose(true);
  const relay = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
  const clock = { now: Date.parse('2026-12-26T15:00:00Z') };
  const dataDir = await mkdtemp(join(tmpdir(), 'boshi-usage-'));
  const make = (options: Partial<UsageOptions> = {}) =>
    new Usage({
      api: medplum,
      dataDir,
      serverAllows: true,
      boshiVersion: '0.1.0',
      fetch: relay,
      now: () => clock.now,
      ...options,
    });
  const sent = () =>
    relay.mock.calls.map(([, init]) => JSON.parse(init?.body as string) as DailySummary);
  const file = () => readFile(join(dataDir, 'usage.json'), 'utf8');
  return { medplum, choose, relay, clock, make, usage: make(), sent, file };
}

describe('Usage', () => {
  it('sends one summary for a day, once it is over', async () => {
    const { usage, clock, sent } = await start();
    await usage.count('doe', home);
    await usage.count('doe', home);
    await usage.sendDue();
    expect(sent()).toEqual([]);
    clock.now += 15 * HOUR; // 06:00 the next day: later than any household's time.
    await usage.sendDue();
    await usage.sendDue();
    const [summary, ...more] = sent();
    expect(more).toEqual([]);
    expect(summary).toMatchObject({
      day: '2026-12-26',
      boshiVersion: '0.1.0',
      medplumVersion: '5.3.1',
      features: { 'page.home': 2 },
    });
    // The household's own ID in Medplum stays home.
    expect(JSON.stringify(summary)).not.toMatch(/doe/i);
    expect(await usage.status('doe')).toEqual({
      serverAllows: true,
      lastSent: { at: '2026-12-27T06:00:00.000Z', summary },
    });
  });

  it('keeps the same ID and the counts through a restart', async () => {
    const { usage, make, clock, sent } = await start();
    await usage.count('doe', home);
    clock.now += 24 * HOUR;
    await make().count('doe', home);
    clock.now += 24 * HOUR;
    await make().sendDue();
    expect(sent().map((s) => s.day)).toEqual(['2026-12-26', '2026-12-27']);
    expect(new Set(sent().map((s) => s.household)).size).toBe(1);
  });

  it('forgets everything once turned off, and starts again with a new ID', async () => {
    const { usage, choose, clock, sent, file } = await start();
    await usage.count('doe', home);
    clock.now += 24 * HOUR;
    await usage.sendDue();
    await usage.count('doe', home);
    choose(false);
    clock.now += 24 * HOUR;
    await usage.sendDue();
    expect(sent()).toHaveLength(1);
    expect(await file()).toBe('{}');
    await usage.count('doe', home);
    expect(await usage.status('doe')).toEqual({ serverAllows: true });
    expect(await file()).toBe('{}');
    choose(true);
    await usage.count('doe', home);
    clock.now += 24 * HOUR;
    await usage.sendDue();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]?.household).not.toBe(sent()[0]?.household);
  });

  it('keeps and sends nothing when the server turns it off', async () => {
    const { usage, make, clock, relay, file } = await start();
    await usage.count('doe', home);
    clock.now += 24 * HOUR;
    const off = make({ serverAllows: false });
    await off.count('doe', home);
    await off.sendDue();
    expect(relay).not.toHaveBeenCalled();
    expect(await file()).toBe('{}');
    expect(await off.status('doe')).toEqual({ serverAllows: false });
  });

  it('tries again when a summary did not arrive, for a week', async () => {
    const { usage, clock, relay, sent } = await start();
    relay.mockRejectedValueOnce(new Error('offline'));
    await usage.count('doe', home);
    clock.now += 24 * HOUR;
    await usage.sendDue();
    await usage.sendDue();
    expect(sent()).toHaveLength(2);
    expect(sent()[0]).toEqual(sent()[1]);

    relay.mockReset().mockResolvedValue(new Response(null, { status: 502 }));
    await usage.count('doe', home);
    clock.now += 9 * 24 * HOUR;
    await usage.sendDue();
    await usage.sendDue();
    expect(relay).toHaveBeenCalledOnce();
  });

  it('sends nothing when the household’s choice cannot be read', async () => {
    const { usage, medplum, clock, relay } = await start();
    await usage.count('doe', home);
    clock.now += 24 * HOUR;
    medplum.read = () => Promise.reject(new Error('down'));
    await usage.sendDue();
    expect(relay).not.toHaveBeenCalled();
  });
});
