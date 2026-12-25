import type { Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MembersProvider } from '../../members/MembersContext.tsx';
import {
  bringInRecords,
  disconnectPortal,
  loadConnections,
  openPortal,
  startConnection,
  type ConnectionList,
  type PortalConnection,
} from '../../portals/connector-api.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { PatientPortals } from './PatientPortals.tsx';

vi.mock('../../portals/connector-api.ts', () => ({
  loadConnections: vi.fn(),
  startConnection: vi.fn(),
  bringInRecords: vi.fn(),
  disconnectPortal: vi.fn(),
  openPortal: vi.fn(),
}));

const empty: ConnectionList = { ready: true, sandbox: true, connections: [] };

async function show(
  list: ConnectionList,
  url = '/settings',
  extra: Partial<PortalConnection> = {},
) {
  const medplum = new MockClient();
  const jane = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
  });
  const connection: PortalConnection = {
    approved: false,
    id: 'c1',
    memberId: jane.id,
    portalName: 'Epic test portal',
    patientName: 'Pat Example',
    connectedAt: '2026-01-01T00:00:00Z',
    signInEndsAt: '2026-01-01T01:00:00Z',
    ...extra,
  };
  vi.mocked(loadConnections).mockResolvedValue(
    list === empty ? list : { ...list, connections: [connection] },
  );
  renderWithProviders(
    <MembersProvider>
      <PatientPortals />
    </MembersProvider>,
    { medplum, url },
  );
  return { jane, connection };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('PatientPortals', () => {
  it('sends the chosen member to the portal', async () => {
    vi.mocked(startConnection).mockResolvedValue('https://portal.test/authorize');
    const { jane } = await show(empty);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a test portal' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect a test portal' });
    const go = within(dialog).getByRole('button', { name: 'Go to sign-in' });
    await userEvent.click(go);
    expect(within(dialog).getByText('Choose a family member.')).toBeDefined();

    await userEvent.click(within(dialog).getByRole('textbox', { name: 'Family member' }));
    await userEvent.click(await screen.findByRole('option', { name: /Jane/, hidden: true }));
    await userEvent.click(go);
    await waitFor(() => {
      expect(openPortal).toHaveBeenCalledWith('https://portal.test/authorize');
    });
    expect(vi.mocked(startConnection).mock.calls[0]?.[1]).toBe(jane.id);
  });

  it('shows how the sign-in went and who was chosen, and disconnects', async () => {
    await show({ ...empty }, '/settings?portal=connected');
    expect(screen.getByText(/^Connected\./)).toBeDefined();
    expect(await screen.findByText(/signed in as Pat Example/)).toBeDefined();

    vi.mocked(loadConnections).mockResolvedValue(empty);
    await userEvent.click(await screen.findByRole('button', { name: /^Disconnect .*Jane/ }));
    const dialog = await screen.findByRole('dialog', { name: /^Disconnect/ });
    expect(within(dialog).getByText(/Records already in Boshi stay/)).toBeDefined();
    expect(disconnectPortal).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => {
      expect(screen.queryByText(/signed in as Pat Example/)).toBeNull();
    });
    expect(vi.mocked(disconnectPortal).mock.calls[0]?.[1]).toBe('c1');
  });

  it('asks first, then brings records in and tells how it went', async () => {
    const { connection } = await show({ ...empty }, '/settings', {
      signInEndsAt: '2999-01-01T00:00:00Z',
    });
    await userEvent.click(await screen.findByRole('button', { name: /^Bring in records/ }));
    const dialog = await screen.findByRole('dialog', { name: /Bring in records/ });
    expect(within(dialog).getByText(/can’t be removed/)).toBeDefined();
    expect(bringInRecords).not.toHaveBeenCalled();

    vi.mocked(loadConnections)
      .mockResolvedValueOnce({
        ...empty,
        connections: [{ ...connection, syncing: { step: 'saving', done: 20, total: 80 } }],
      })
      .mockResolvedValue({
        ...empty,
        connections: [
          {
            ...connection,
            lastSync: {
              at: '2026-01-01T00:10:00Z',
              added: 1,
              updated: 2,
              unchanged: 77,
              skipped: 0,
              signInEnded: false,
              problems: [
                { type: 'Coverage', reason: 'not-available' },
                { type: 'DocumentReference', reason: 'file-missing' },
              ],
            },
          },
        ],
      });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Bring in' }));
    expect(await screen.findByText(/Saving records: 20 of 80/)).toBeDefined();
    expect(
      await screen.findByText(/1 added, 2 updated, 77 already up to date/, {}, { timeout: 5000 }),
    ).toBeDefined();
    expect(screen.getByText(/doesn’t share: insurance/)).toBeDefined();
    expect(screen.getByText(/Try again later for: documents/)).toBeDefined();
  }, 15_000);

  it('doesn’t offer to connect someone who already is', async () => {
    // MockClient has sample patients, so there are others to choose.
    await show({ ...empty });
    await screen.findByText(/signed in as Pat Example/);
    await userEvent.click(screen.getByRole('button', { name: 'Connect a test portal' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect a test portal' });
    await userEvent.click(within(dialog).getByRole('textbox', { name: 'Family member' }));
    expect((await screen.findAllByRole('option', { hidden: true })).length).toBeGreaterThan(0);
    expect(screen.queryByRole('option', { name: /Jane/, hidden: true })).toBeNull();
  });

  it('signs the same member in again when the sign-in has ended', async () => {
    vi.mocked(startConnection).mockResolvedValue('https://portal.test/authorize');
    const { jane } = await show({ ...empty }, '/settings', { approved: true });
    expect(await screen.findByText(/Updates each time you sign in/)).toBeDefined();
    expect(screen.queryByRole('button', { name: /^(Bring in records|Update now)/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Sign in again for .*Jane/ }));
    await waitFor(() => {
      expect(openPortal).toHaveBeenCalledWith('https://portal.test/authorize');
    });
    expect(vi.mocked(startConnection).mock.calls[0]?.[1]).toBe(jane.id);
  });

  it('updates without asking once records were brought in before', async () => {
    await show({ ...empty }, '/settings?portal=updating', {
      approved: true,
      signInEndsAt: '2999-01-01T00:00:00Z',
    });
    expect(screen.getByText(/New records come in below/)).toBeDefined();
    await userEvent.click(await screen.findByRole('button', { name: /^Update now/ }));
    expect(vi.mocked(bringInRecords).mock.calls[0]?.[1]).toBe('c1');
  });

  it('says when the server isn’t set up for portals', async () => {
    vi.mocked(loadConnections).mockResolvedValue({ ...empty, ready: false });
    renderWithProviders(
      <MembersProvider>
        <PatientPortals />
      </MembersProvider>,
    );
    expect(await screen.findByText(/Not set up on this server yet/)).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
