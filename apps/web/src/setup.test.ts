import { HOUSEHOLD_EXTENSION, isUsageDataOn } from '@boshi/fhir-model';
import type { Patient, Project, ProjectMembership } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { describe, expect, it, vi } from 'vitest';
import { DefaultLoginError } from './settings/defaultLogin.ts';
import { installerName, runSetup, type SetupProgress } from './setup.ts';

const credentials = { email: 'parent@example.org', password: 'a long password' };
const request = {
  householdName: 'Doe Family',
  members: [
    { firstName: 'Jane', lastName: 'Doe', birthDate: '1985-03-14' },
    { firstName: 'Mei', lastName: 'Doe', birthDate: '' },
  ],
  usageData: false,
};
const safe = () => Promise.resolve('safe' as const);

/** The installer's household membership, as Project/$init makes it. */
const adminMembership: ProjectMembership = {
  resourceType: 'ProjectMembership',
  id: 'm-admin',
  project: { reference: 'Project/p-home' },
  user: { reference: 'User/u1' },
  profile: { reference: 'Practitioner/pr-admin' },
  admin: true,
  accessPolicy: { reference: 'AccessPolicy/admin' },
};

/** MockClient lacks Project/$init and password sign-in, so stand them in. */
function setupClient() {
  const medplum = new MockClient();
  const created: Project = { resourceType: 'Project', id: 'p-home', name: 'Doe Family' };
  vi.spyOn(medplum, 'get').mockResolvedValue({ user: { resourceType: 'User', id: 'u1' } });
  const post = vi.spyOn(medplum, 'post').mockResolvedValue(created);
  const update = vi
    .spyOn(medplum, 'updateResource')
    .mockImplementation((resource) => Promise.resolve(resource as never));
  let n = 0;
  const create = vi
    .spyOn(medplum, 'createResource')
    .mockImplementation((resource) =>
      Promise.resolve({ ...resource, id: `pat-${String(++n)}` } as never),
    );
  vi.spyOn(medplum, 'searchOne').mockResolvedValue(adminMembership as never);
  const remove = vi.spyOn(medplum, 'deleteResource').mockResolvedValue(undefined);
  const startLogin = vi.spyOn(medplum, 'startLogin').mockResolvedValue({ login: 'l1', code: 'c1' });
  vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
  return { medplum, post, update, create, remove, startLogin };
}

describe('runSetup', () => {
  it("refuses to create anything while Medplum's default login works", async () => {
    const { medplum, post } = setupClient();
    const run = runSetup(medplum, credentials, request, undefined, () => Promise.resolve('unsafe'));
    await expect(run).rejects.toBeInstanceOf(DefaultLoginError);
    await expect(run).rejects.toMatchObject({ status: 'unsafe' });
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses when the login check could not be done', async () => {
    const { medplum, post } = setupClient();
    await expect(
      runSetup(medplum, credentials, request, undefined, () => Promise.resolve('unknown')),
    ).rejects.toMatchObject({ status: 'unknown' });
    expect(post).not.toHaveBeenCalled();
  });

  it('marks the household and stores its usage-data choice', async () => {
    const { medplum, update } = setupClient();
    await runSetup(medplum, credentials, request, undefined, safe);
    const saved = update.mock.calls[0]?.[0] as Project;
    expect(saved.extension).toContainEqual(HOUSEHOLD_EXTENSION);
    expect(isUsageDataOn(saved)).toBe(false);
  });

  it('adds the members to the new household as the server admin', async () => {
    const { medplum, create } = setupClient();
    await runSetup(medplum, credentials, request, undefined, safe);
    const patients = create.mock.calls.map((c) => c[0] as Patient);
    expect(patients.map((p) => p.name?.[0]?.given?.[0])).toEqual(['Jane', 'Mei']);
    expect(patients.every((p) => p.meta?.project === 'p-home')).toBe(true);
  });

  it('makes the installer the first member: their own Patient, no separate Practitioner', async () => {
    const { medplum, update, remove, startLogin } = setupClient();
    await runSetup(medplum, credentials, request, undefined, safe);
    const membership = update.mock.calls
      .map((c) => c[0])
      .find((r) => r.resourceType === 'ProjectMembership');
    expect(membership).toMatchObject({
      id: 'm-admin',
      profile: { reference: 'Patient/pat-1', display: 'Jane Doe' },
      admin: true,
      accessPolicy: { reference: 'AccessPolicy/admin' },
    });
    expect(remove).toHaveBeenCalledWith('Practitioner', 'pr-admin');
    // Signs in once, at the end, straight to the finished household.
    expect(startLogin).toHaveBeenCalledTimes(1);
    expect(startLogin).toHaveBeenCalledWith({
      ...credentials,
      scope: 'openid offline_access',
      projectId: 'p-home',
    });
    const order = [
      update.mock.invocationCallOrder.at(-1) ?? 0,
      remove.mock.invocationCallOrder[0] ?? 0,
      startLogin.mock.invocationCallOrder[0] ?? 0,
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('carries on where it stopped when tried again, without a second household', async () => {
    const { medplum, post, create, startLogin } = setupClient();
    startLogin.mockRejectedValueOnce(new Error('Network down'));
    const progress: SetupProgress = { patientIds: [] };
    await expect(
      runSetup(medplum, credentials, request, undefined, safe, progress),
    ).rejects.toThrow('Network down');
    await runSetup(medplum, credentials, request, undefined, safe, progress);
    expect(post).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(2);
  });
});

describe('installerName', () => {
  it("leaves out Medplum's placeholder name", () => {
    expect(
      installerName({ resourceType: 'User', firstName: 'Medplum', lastName: 'Admin' }),
    ).toEqual({ firstName: '', lastName: '' });
    expect(installerName({ resourceType: 'User', firstName: 'Jane', lastName: 'Doe' })).toEqual({
      firstName: 'Jane',
      lastName: 'Doe',
    });
  });
});
