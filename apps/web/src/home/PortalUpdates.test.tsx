import type { Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MembersProvider } from '../members/MembersContext.tsx';
import { loadConnections, type PortalConnection } from '../portals/connector-api.ts';
import { renderWithProviders } from '../test-utils.tsx';
import { PortalUpdates } from './PortalUpdates.tsx';

vi.mock('../portals/connector-api.ts', () => ({ loadConnections: vi.fn() }));

const DAY = 24 * 60 * 60_000;

async function show({ admin = true, days = 31, signInEnded = false } = {}) {
  const medplum = new MockClient();
  vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(admin);
  vi.spyOn(medplum, 'isSuperAdmin').mockReturnValue(false);
  const jane = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
  });
  const connection: PortalConnection = {
    id: 'c1',
    memberId: jane.id,
    portalName: 'Epic test portal',
    connectedAt: '2026-01-01T00:00:00Z',
    signInEndsAt: '2026-01-01T01:00:00Z',
    sandbox: true,
    staysSignedIn: false,
    signInEnded,
    nightly: true,
    approved: true,
    lastSync: {
      at: new Date(Date.now() - days * DAY).toISOString(),
      added: 1,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      problems: [],
      signInEnded: false,
    },
  };
  vi.mocked(loadConnections).mockResolvedValue({
    ready: true,
    testPortal: true,
    realPortals: false,
    connections: [connection],
  });
  renderWithProviders(
    <MembersProvider>
      <PortalUpdates />
    </MembersProvider>,
    { medplum },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('PortalUpdates', () => {
  it('says whose portal records are over a month old, and where to update them', async () => {
    await show();
    expect(await screen.findByText(/^Jane Doe, Epic test portal: last updated/)).toBeDefined();
    expect(screen.getByRole('link', { name: /Settings/ }).getAttribute('href')).toBe('/settings');
  });

  it('says nothing about newer ones', async () => {
    await show({ days: 5 });
    await waitFor(() => {
      expect(loadConnections).toHaveBeenCalled();
    });
    expect(screen.queryByText(/out of date/)).toBeNull();
  });

  it('asks for a new sign-in when the portal ended one that lasted', async () => {
    await show({ days: 1, signInEnded: true });
    expect(
      await screen.findByText('Jane Doe, Epic test portal: sign in again to get new records'),
    ).toBeDefined();
  });

  it('asks nothing for people who aren’t household admins', async () => {
    await show({ admin: false });
    expect(loadConnections).not.toHaveBeenCalled();
  });
});
