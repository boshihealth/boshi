import type { Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MembersProvider } from '../../members/MembersContext.tsx';
import {
  disconnectPortal,
  loadConnections,
  openPortal,
  startConnection,
  type ConnectionList,
} from '../../portals/connector-api.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { PatientPortals } from './PatientPortals.tsx';

vi.mock('../../portals/connector-api.ts', () => ({
  loadConnections: vi.fn(),
  startConnection: vi.fn(),
  disconnectPortal: vi.fn(),
  openPortal: vi.fn(),
}));

const empty: ConnectionList = { ready: true, sandbox: true, connections: [] };

async function show(list: ConnectionList, url = '/settings') {
  const medplum = new MockClient();
  const jane = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
  });
  const connection = {
    id: 'c1',
    memberId: jane.id,
    portalName: 'Epic test portal',
    patientName: 'Pat Example',
    connectedAt: '2026-01-01T00:00:00Z',
    signInEndsAt: '2026-01-01T01:00:00Z',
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
  return jane;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('PatientPortals', () => {
  it('sends the chosen member to the portal', async () => {
    vi.mocked(startConnection).mockResolvedValue('https://portal.test/authorize');
    const jane = await show(empty);
    const connect = await screen.findByRole('button', { name: 'Connect test portal' });
    await userEvent.click(connect);
    expect(screen.getByText('Choose a family member.')).toBeDefined();

    await userEvent.click(screen.getByRole('textbox', { name: 'Family member' }));
    await userEvent.click(await screen.findByRole('option', { name: /Jane/, hidden: true }));
    await userEvent.click(connect);
    await waitFor(() => {
      expect(openPortal).toHaveBeenCalledWith('https://portal.test/authorize');
    });
    expect(vi.mocked(startConnection).mock.calls[0]?.[1]).toBe(jane.id);
  });

  it('shows how the sign-in went and who was chosen, and disconnects', async () => {
    await show({ ...empty }, '/settings?portal=connected');
    expect(screen.getByText(/^Connected\./)).toBeDefined();
    expect(await screen.findByText(/signed in as Pat Example/)).toBeDefined();
    expect(screen.getByText(/Sign-in ended/)).toBeDefined();

    vi.mocked(loadConnections).mockResolvedValue(empty);
    await userEvent.click(await screen.findByRole('button', { name: /^Disconnect .*Jane/ }));
    await waitFor(() => {
      expect(screen.queryByText(/signed in as Pat Example/)).toBeNull();
    });
    expect(vi.mocked(disconnectPortal).mock.calls[0]?.[1]).toBe('c1');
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
