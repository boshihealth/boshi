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
  searchPortals,
  setNightlyUpdates,
  startConnection,
  type ConnectionList,
  type PortalConnection,
} from '../../portals/connector-api.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { PatientPortals } from './PatientPortals.tsx';

vi.mock('../../portals/connector-api.ts', () => ({
  TEST_PORTAL_ID: 'test',
  searchPortals: vi.fn(),
  loadConnections: vi.fn(),
  startConnection: vi.fn(),
  bringInRecords: vi.fn(),
  disconnectPortal: vi.fn(),
  setNightlyUpdates: vi.fn(),
  openPortal: vi.fn(),
}));

const empty: ConnectionList = {
  ready: true,
  testPortal: true,
  realPortals: false,
  connections: [],
};

/** Opens the Connect window and chooses Jane. */
async function connectJane() {
  await userEvent.click(await screen.findByRole('button', { name: 'Connect a portal' }));
  const dialog = await screen.findByRole('dialog', { name: 'Connect a portal' });
  await userEvent.click(within(dialog).getByRole('textbox', { name: 'Family member' }));
  await userEvent.click(await screen.findByRole('option', { name: /Jane/, hidden: true }));
  return within(dialog);
}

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
    sandbox: true,
    staysSignedIn: false,
    nightly: true,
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
  it('lets someone who isn’t an admin connect only their own record', async () => {
    vi.mocked(loadConnections).mockResolvedValue(empty);
    vi.mocked(searchPortals).mockResolvedValue([]);
    vi.mocked(startConnection).mockResolvedValue('https://portal.test/authorize');
    const medplum = new MockClient();
    const sam = await medplum.createResource<Patient>({
      resourceType: 'Patient',
      name: [{ given: ['Sam'], family: 'Doe' }],
    });
    vi.spyOn(medplum, 'getProfile').mockReturnValue(sam);
    vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(false);
    renderWithProviders(
      <MembersProvider>
        <PatientPortals />
      </MembersProvider>,
      { medplum, url: '/settings' },
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Connect a portal' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Connect a portal' }));
    expect(screen.getByText('Connect your own patient portal, like MyChart.')).toBeDefined();
    expect(dialog.queryByRole('textbox', { name: 'Family member' })).toBeNull();
    expect(dialog.getByText(/Household admins, .* can see the records/)).toBeDefined();
  });

  it('sends the chosen member to the portal', async () => {
    vi.mocked(startConnection).mockResolvedValue('https://portal.test/authorize');
    const { jane } = await show(empty);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a portal' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect a portal' });
    const go = within(dialog).getByRole('button', { name: 'Go to sign-in' });
    await userEvent.click(go);
    expect(within(dialog).getByText('Choose a family member.')).toBeDefined();
    expect(within(dialog).getByText('Choose a hospital or clinic.')).toBeDefined();

    await userEvent.click(within(dialog).getByRole('textbox', { name: 'Family member' }));
    await userEvent.click(await screen.findByRole('option', { name: /Jane/, hidden: true }));
    await userEvent.click(within(dialog).getByRole('button', { name: /^Epic’s test portal/ }));
    expect(within(dialog).getByText(/not a real one/)).toBeDefined();
    await userEvent.click(go);
    await waitFor(() => {
      expect(openPortal).toHaveBeenCalledWith('https://portal.test/authorize');
    });
    expect(vi.mocked(startConnection).mock.calls[0]?.[1]).toEqual({
      memberId: jane.id,
      portalId: 'test',
    });
  });

  it('finds a hospital by name or city, and sends the member to its portal', async () => {
    vi.mocked(startConnection).mockResolvedValue('https://portal.test/authorize');
    vi.mocked(searchPortals).mockResolvedValue([
      { id: 'general', name: 'General Health', states: ['WA', 'OR'], match: 'Springfield' },
    ]);
    const { jane } = await show({ ...empty, testPortal: false, realPortals: true });
    const dialog = await connectJane();
    expect(dialog.queryByRole('button', { name: /test portal/ })).toBeNull();
    await userEvent.type(dialog.getByRole('searchbox', { name: 'Hospital or clinic' }), 'spring');
    await userEvent.click(await dialog.findByRole('button', { name: /^General Health/ }));
    // One question once typing stops, not one for each letter.
    expect(vi.mocked(searchPortals).mock.calls.map((call) => call[1])).toEqual(['spring']);
    expect(dialog.getByText('Springfield · WA, OR')).toBeDefined();

    await userEvent.click(dialog.getByRole('button', { name: 'Go to sign-in' }));
    await waitFor(() => {
      expect(openPortal).toHaveBeenCalled();
    });
    expect(vi.mocked(startConnection).mock.calls[0]?.[1]).toEqual({
      memberId: jane.id,
      portalId: 'general',
    });
  });

  it('says when nothing is found, and when real portals aren’t set up', async () => {
    vi.mocked(searchPortals).mockResolvedValue([]);
    await show(empty);
    const dialog = await connectJane();
    const search = dialog.getByRole('searchbox', { name: 'Hospital or clinic' });
    await userEvent.type(search, 'zzz');
    expect(await dialog.findByText(/Nothing found for “zzz”/)).toBeDefined();

    vi.mocked(searchPortals).mockResolvedValue([
      { id: 'general', name: 'General Health', states: ['WA'] },
    ]);
    await userEvent.clear(search);
    await userEvent.type(search, 'general');
    await userEvent.click(await dialog.findByRole('button', { name: /^General Health/ }));
    expect(dialog.getByText(/aren’t set up on this server yet/)).toBeDefined();
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Go to sign-in' }).disabled).toBe(
      true,
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Change hospital or clinic' }));
    expect(dialog.getByRole('searchbox', { name: 'Hospital or clinic' })).toBeDefined();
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

  it('lets someone connect a second portal', async () => {
    await show({ ...empty });
    await screen.findByText(/signed in as Pat Example/);
    const dialog = await connectJane();
    expect(dialog.getByRole('searchbox', { name: 'Hospital or clinic' })).toBeDefined();
  });

  it('offers to update long after signing in when the portal stays signed in', async () => {
    await show({ ...empty }, '/settings', { approved: true, staysSignedIn: true });
    expect(await screen.findByRole('button', { name: /^Update now for .*Jane/ })).toBeDefined();
    expect(screen.getByText(/^Stays signed in/)).toBeDefined();
    expect(screen.queryByRole('button', { name: /^Sign in again/ })).toBeNull();
  });

  it('turns nightly updates off, where the portal stays signed in', async () => {
    const { connection } = await show({ ...empty }, '/settings', {
      approved: true,
      staysSignedIn: true,
    });
    const toggle = await screen.findByRole('switch', { name: /^Update every night for .*Jane/ });
    expect(screen.getByText(/New records come in every night/)).toBeDefined();
    vi.mocked(loadConnections).mockResolvedValue({
      ...empty,
      connections: [{ ...connection, nightly: false }],
    });
    await userEvent.click(toggle);
    expect(await screen.findByText(/Choose Update now to get new records/)).toBeDefined();
    expect(vi.mocked(setNightlyUpdates).mock.calls[0]?.slice(1)).toEqual(['c1', false]);
  });

  it('asks for a new sign-in when the portal ended one that lasted', async () => {
    await show({ ...empty }, '/settings', {
      approved: true,
      signInEnded: true,
      syncFailed: true,
      signInEndsAt: '2999-01-01T00:00:00Z',
    });
    expect(await screen.findByText(/The portal sign-in has ended/)).toBeDefined();
    expect(screen.getByRole('button', { name: /^Sign in again for .*Jane/ })).toBeDefined();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('signs the same member in again when the sign-in has ended', async () => {
    vi.mocked(startConnection).mockResolvedValue('https://portal.test/authorize');
    await show({ ...empty }, '/settings', { approved: true });
    expect(await screen.findByText(/Updates each time you sign in/)).toBeDefined();
    expect(screen.queryByRole('button', { name: /^(Bring in records|Update now)/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Sign in again for .*Jane/ }));
    await waitFor(() => {
      expect(openPortal).toHaveBeenCalledWith('https://portal.test/authorize');
    });
    expect(vi.mocked(startConnection).mock.calls[0]?.[1]).toEqual({ connectionId: 'c1' });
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
