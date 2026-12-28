import type { MedplumClient } from '@medplum/core';
import type { Patient, ProjectMembership, Resource } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MembersProvider } from '../../members/MembersContext.tsx';
import {
  disconnectPortal,
  loadConnections,
  type PortalConnection,
} from '../../portals/connector-api.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { FamilySettings } from './FamilySettings.tsx';

vi.mock('../../portals/connector-api.ts', () => ({
  loadConnections: vi.fn(),
  disconnectPortal: vi.fn(),
}));

const patient = (id: string, given: string): Patient => ({
  resourceType: 'Patient',
  id,
  name: [{ given: [given], family: 'Doe' }],
});

const access = (...ids: string[]) => [
  { policy: { reference: 'AccessPolicy/shared' } },
  ...ids.map((id) => ({
    policy: { reference: 'AccessPolicy/one' },
    parameter: [{ name: 'patient', valueReference: { reference: `Patient/${id}` } }],
  })),
];

const membership = (id: string, extra: Partial<ProjectMembership> = {}): ProjectMembership => ({
  resourceType: 'ProjectMembership',
  id: `m-${id}`,
  project: { reference: 'Project/123' },
  user: { reference: `User/u-${id}` },
  profile: { reference: `Patient/${id}` },
  ...extra,
});

const connection = (extra: Partial<PortalConnection> = {}): PortalConnection => ({
  id: 'c-mei',
  memberId: 'mei',
  portalName: 'Epic test portal',
  sandbox: true,
  staysSignedIn: true,
  nightly: true,
  approved: true,
  connectedAt: '2026-01-01T00:00:00Z',
  signInEndsAt: '2026-01-01T01:00:00Z',
  ...extra,
});

/** Jane (signed in, set up the household), Sam (has a login) and Mei (no login). */
function show(options: { connections?: PortalConnection[]; jobStatus?: string } = {}) {
  const medplum: MedplumClient = new MockClient();
  const steps: string[] = [];
  const results: Record<string, Resource[]> = {
    Patient: [patient('jane', 'Jane'), patient('mei', 'Mei'), patient('sam', 'Sam')],
    ProjectMembership: [
      membership('jane', { admin: true }),
      membership('sam', { access: access('sam', 'mei') }),
    ],
  };
  vi.spyOn(medplum, 'searchResources').mockImplementation(((type: string) =>
    Promise.resolve([...(results[type] ?? [])])) as never);
  vi.spyOn(medplum, 'getProjectMembership').mockReturnValue(membership('jane'));
  vi.spyOn(medplum, 'readResource').mockResolvedValue({
    resourceType: 'Project',
    id: '123',
    owner: { reference: 'User/u-jane' },
  } as never);
  const update = vi.spyOn(medplum, 'updateResource').mockImplementation(((r: Resource) => {
    steps.push('access');
    return Promise.resolve(r);
  }) as never);
  const post = vi.spyOn(medplum, 'post').mockImplementation(() => {
    steps.push('records');
    results.Patient = results.Patient?.filter((p) => p.id !== 'mei') ?? [];
    return Promise.resolve({
      resourceType: 'OperationOutcome',
      issue: [{ diagnostics: 'http://other-address.test/fhir/R4/job/job-1/status' }],
    });
  });
  const get = vi
    .spyOn(medplum, 'get')
    .mockResolvedValue({ resourceType: 'AsyncJob', status: options.jobStatus ?? 'completed' });
  vi.mocked(loadConnections).mockResolvedValue({
    ready: true,
    testPortal: true,
    realPortals: true,
    connections: options.connections ?? [],
  });
  vi.mocked(disconnectPortal).mockImplementation(() => {
    steps.push('portal');
    return Promise.resolve();
  });
  renderWithProviders(
    <MembersProvider>
      <FamilySettings onChanged={() => undefined} />
    </MembersProvider>,
    { medplum },
  );
  return { steps, update, post, get };
}

async function askToDelete(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Delete ${name}` }));
  return within(await screen.findByRole('dialog', { name: `Delete ${name}?` }));
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('FamilySettings', () => {
  it('deletes someone once their name is typed: portals, then access, then records', async () => {
    const { steps, update, post, get } = show({
      connections: [connection(), connection({ id: 'c-jane', memberId: 'jane' })],
    });
    const dialog = await askToDelete('Mei Doe');
    const go = await dialog.findByRole('button', { name: 'Delete for good' });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(dialog.getByLabelText('Type Mei to confirm'), 'mei');
    await userEvent.click(go);

    await waitFor(() => {
      expect(screen.queryByText('Mei Doe')).toBeNull();
    });
    expect(steps).toEqual(['portal', 'access', 'records']);
    expect(vi.mocked(disconnectPortal).mock.calls.map((call) => call[1])).toEqual(['c-mei']);
    // Sam no longer has access to Mei, but keeps their own.
    expect((update.mock.calls[0]?.[0] as ProjectMembership).access).toEqual(access('sam'));
    expect(String(post.mock.calls[0]?.[0])).toMatch(
      /\/fhir\/R4\/Patient\/mei\/\$expunge\?everything=true$/,
    );
    // Asked on Boshi's own address, not the one the server gave.
    expect(String(get.mock.calls[0]?.[0])).toMatch(/\/fhir\/R4\/job\/job-1\/status$/);
    expect(String(get.mock.calls[0]?.[0])).not.toContain('other-address');
    expect(screen.getByText('Jane Doe')).toBeDefined();
  });

  it('says so when the server could not delete everything', async () => {
    show({ jobStatus: 'error' });
    const dialog = await askToDelete('Mei Doe');
    await userEvent.type(await dialog.findByLabelText('Type Mei to confirm'), 'Mei');
    await userEvent.click(dialog.getByRole('button', { name: 'Delete for good' }));
    expect(await dialog.findByText(/Not everything could be deleted/)).toBeDefined();
  });

  it('does not delete yourself, or someone who can sign in', async () => {
    const { post } = show();
    const mine = await askToDelete('Jane Doe');
    expect(await mine.findByText(/You can’t delete yourself/)).toBeDefined();
    await userEvent.click(mine.getByRole('button', { name: 'OK' }));
    const sams = await askToDelete('Sam Doe');
    expect(await sams.findByText(/Remove their access first/)).toBeDefined();
    expect(sams.queryByRole('button', { name: 'Delete for good' })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('waits for records that are coming in', async () => {
    show({ connections: [connection({ syncing: { step: 'reading' } })] });
    const dialog = await askToDelete('Mei Doe');
    expect(await dialog.findByText(/Records are coming in/)).toBeDefined();
  });

  it('does not delete when the portals can’t be checked', async () => {
    const { post } = show();
    vi.mocked(loadConnections).mockRejectedValue(new Error('The connector isn’t answering.'));
    const dialog = await askToDelete('Mei Doe');
    expect(await dialog.findByText('The connector isn’t answering.')).toBeDefined();
    expect(post).not.toHaveBeenCalled();
  });
});
