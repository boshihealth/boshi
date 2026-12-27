import { FEATURES } from '@boshi/usage';
import { MockClient } from '@medplum/mock';
import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils.tsx';
import { LastSent } from './LastSent.tsx';
import { countUse, flushUsage, useUsageCounting } from './usage.ts';
import { FEATURE_NAMES } from './usageData.ts';

const server = vi.fn<typeof fetch>();
const bodies = () =>
  server.mock.calls.map(([, init]) => JSON.parse(init?.body as string) as unknown);

function client() {
  const medplum = new MockClient();
  vi.spyOn(medplum, 'getAccessToken').mockReturnValue('token');
  vi.spyOn(medplum, 'refreshIfExpired').mockResolvedValue(undefined);
  return medplum;
}

beforeEach(() => {
  server.mockReset().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', server);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function Page() {
  useUsageCounting('page.summary');
  return <p>Summary</p>;
}

describe('usage counting', () => {
  it('hands counts to the household’s own server, once', async () => {
    const medplum = client();
    countUse('add.log');
    countUse('add.log');
    await flushUsage(medplum);
    await flushUsage(medplum);
    expect(server.mock.calls.map(([url]) => url)).toEqual(['/api/accounts/usage']);
    expect(bodies()).toEqual([{ features: { 'add.log': 2 }, errors: [] }]);
  });

  it('keeps the counts for later when the server cannot be reached', async () => {
    const medplum = client();
    server.mockRejectedValueOnce(new Error('offline'));
    countUse('add.log');
    await flushUsage(medplum);
    countUse('add.document');
    await flushUsage(medplum);
    expect(bodies()[1]).toEqual({ features: { 'add.log': 1, 'add.document': 1 }, errors: [] });
  });

  it('counts page visits and errors, never an error’s words', async () => {
    const medplum = client();
    renderWithProviders(<Page />, { medplum });
    window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('Jane Doe') }));
    await flushUsage(medplum);
    expect(bodies()).toEqual([
      {
        features: { 'page.summary': 1 },
        errors: [{ type: 'TypeError', place: 'unknown', count: 1 }],
      },
    ]);
  });

  it('drops what is left when the signed-in pages close', async () => {
    const medplum = client();
    renderWithProviders(<Page />, { medplum }).unmount();
    await flushUsage(medplum);
    expect(server).not.toHaveBeenCalled();
  });
});

describe('LastSent', () => {
  it('has words for everything that can be counted', () => {
    expect(FEATURE_NAMES.map(([feature]) => feature)).toEqual([...FEATURES]);
  });

  it('shows all of the last summary', () => {
    renderWithProviders(
      <LastSent
        lastSent={{
          at: '2026-12-27T03:00:00Z',
          summary: {
            format: 1,
            household: '3f0e8a52-6c1b-4d9e-8a77-0b1c2d3e4f50',
            day: '2026-12-26',
            boshiVersion: '0.1.0',
            medplumVersion: '5.3.1',
            features: { 'page.home': 3 },
            errors: [{ type: 'TypeError', place: 'index-a.js:1:2', count: 1 }],
          },
        }}
      />,
    );
    expect(screen.getByText('What was used on Dec 26, 2026')).toBeDefined();
    expect(screen.getByText('Opened Home: 3')).toBeDefined();
    expect(screen.getByText('index-a.js:1:2')).toBeDefined();
    expect(screen.getByText('3f0e8a52-6c1b-4d9e-8a77-0b1c2d3e4f50')).toBeDefined();
  });
});
