import type { ProjectMembership } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseMembership, signIn } from './auth.ts';
import { unwrapProject } from './setup.ts';

const membership = (id: string, projectId: string, projectName: string): ProjectMembership => ({
  resourceType: 'ProjectMembership',
  id,
  project: { reference: `Project/${projectId}`, display: projectName },
  user: { reference: 'User/u1' },
  profile: { reference: 'Practitioner/p1' },
});

const superAdmin = membership('m-admin', 'p-admin', 'Super Admin');
const household = membership('m-home', 'p-home', 'The Shen family');
const otherHousehold = membership('m-other', 'p-other', 'Grandparents');

describe('chooseMembership', () => {
  it('prefers a household over the server admin project', () => {
    expect(chooseMembership([superAdmin, household])).toBe(household);
  });

  it('falls back to the admin project when there is no household (fresh server)', () => {
    expect(chooseMembership([superAdmin])).toBe(superAdmin);
  });

  it('picks the requested project when given one', () => {
    expect(chooseMembership([superAdmin, household, otherHousehold], 'p-other')).toBe(
      otherHousehold,
    );
  });
});

describe('unwrapProject', () => {
  it('accepts a Project returned directly', () => {
    expect(unwrapProject({ resourceType: 'Project', id: 'p1', name: 'Shen' }).id).toBe('p1');
  });

  it('accepts a Project wrapped in Parameters', () => {
    expect(
      unwrapProject({
        resourceType: 'Parameters',
        parameter: [
          { name: 'return', resource: { resourceType: 'Project', id: 'p2', name: 'Shen' } },
        ],
      }).id,
    ).toBe('p2');
  });

  it('rejects anything else', () => {
    expect(() => unwrapProject({ resourceType: 'Parameters', parameter: [] })).toThrow();
  });
});

describe('signIn', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('names the remembered household, so a login that belongs to it is found', async () => {
    localStorage.setItem('boshi.household', 'p-home');
    const medplum = new MockClient();
    const startLogin = vi
      .spyOn(medplum, 'startLogin')
      .mockResolvedValue({ login: 'l1', code: 'c1' });
    vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
    await signIn(medplum, { email: 'jane@example.com', password: 'blue-kite-42' });
    expect(startLogin).toHaveBeenCalledWith({
      email: 'jane@example.com',
      password: 'blue-kite-42',
      projectId: 'p-home',
    });
  });

  it('tries again without a remembered household that no longer works', async () => {
    localStorage.setItem('boshi.household', 'p-gone');
    const medplum = new MockClient();
    const startLogin = vi
      .spyOn(medplum, 'startLogin')
      .mockRejectedValueOnce(new Error('User not found'))
      .mockResolvedValueOnce({ login: 'l1', code: 'c1' });
    vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
    await signIn(medplum, { email: 'john@example.com', password: 'blue-kite-42' });
    expect(startLogin).toHaveBeenLastCalledWith({
      email: 'john@example.com',
      password: 'blue-kite-42',
    });
  });

  it('remembers the household it signed in to', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'startLogin').mockResolvedValue({ login: 'l1', code: 'c1' });
    vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
    await signIn(medplum, { email: 'john@example.com', password: 'blue-kite-42' });
    expect(localStorage.getItem('boshi.household')).toBe(medplum.getProject()?.id);
  });
});
