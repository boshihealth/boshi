import type { LoginAuthenticationResponse } from '@medplum/core';
import type { ProjectMembership } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishSignIn, signIn, startSignIn } from './auth.ts';
import { unwrapProject } from './setup.ts';

const membership = (id: string, projectId: string, projectName: string): ProjectMembership => ({
  resourceType: 'ProjectMembership',
  id,
  project: { reference: `Project/${projectId}`, display: projectName },
  user: { reference: 'User/u1' },
  profile: { reference: `Patient/${id}` },
});

const superAdmin = membership('m-admin', 'p-admin', 'Super Admin');
const doe = membership('m-doe', 'p-doe', 'The Doe family');
const lee = membership('m-lee', 'p-lee', 'The Lee family');
const credentials = { email: 'jane@example.com', password: 'blue-kite-42' };

/** A MockClient whose password sign-in answers with these memberships. */
function client(memberships: ProjectMembership[] | undefined, code?: string) {
  const medplum = new MockClient();
  const response = {
    login: 'l1',
    ...(code ? { code } : {}),
    ...(memberships ? { memberships } : {}),
  } as LoginAuthenticationResponse;
  const startLogin = vi.spyOn(medplum, 'startLogin').mockResolvedValue(response);
  const post = vi.spyOn(medplum, 'post').mockResolvedValue({ login: 'l1', code: 'c2' });
  const processCode = vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
  return { medplum, startLogin, post, processCode };
}

afterEach(() => {
  localStorage.clear();
});

describe('startSignIn', () => {
  it('needs only the email and password: logins belong to the server', async () => {
    const { medplum, startLogin } = client(undefined, 'c1');
    expect(await startSignIn(medplum, credentials)).toEqual({ kind: 'signed-in' });
    expect(startLogin).toHaveBeenCalledWith({
      ...credentials,
      // Without this the session ends after an hour.
      scope: 'openid offline_access',
    });
  });

  it('goes straight in when the person is in one household (besides the admin project)', async () => {
    const { medplum, post } = client([superAdmin, doe]);
    expect(await startSignIn(medplum, credentials)).toEqual({ kind: 'signed-in' });
    expect(post).toHaveBeenCalledWith('auth/profile', { login: 'l1', profile: 'm-doe' });
  });

  it('asks which household when there are several, never offering the admin project', async () => {
    const { medplum, post, processCode } = client([superAdmin, doe, lee]);
    const result = await startSignIn(medplum, credentials);
    expect(result.kind).toBe('choose');
    expect(result.kind === 'choose' && result.households.map((h) => h.name)).toEqual([
      'The Doe family',
      'The Lee family',
    ]);
    expect(post).not.toHaveBeenCalled();
    expect(processCode).not.toHaveBeenCalled();
  });

  it('lists the household opened last on this device first', async () => {
    localStorage.setItem('boshi.lastHousehold', 'p-lee');
    const { medplum } = client([doe, lee]);
    const result = await startSignIn(medplum, credentials);
    expect(result.kind === 'choose' && result.households[0]?.projectId).toBe('p-lee');
  });

  it('opens the admin project when there is no household yet (a fresh server)', async () => {
    const { medplum, post } = client([superAdmin]);
    await startSignIn(medplum, credentials);
    expect(post).toHaveBeenCalledWith('auth/profile', { login: 'l1', profile: 'm-admin' });
  });

  it('opens a given household directly', async () => {
    const { medplum, startLogin } = client(undefined, 'c1');
    await startSignIn(medplum, credentials, 'p-lee');
    expect(startLogin).toHaveBeenCalledWith({
      ...credentials,
      scope: 'openid offline_access',
      projectId: 'p-lee',
    });
  });
});

describe('finishSignIn', () => {
  it('signs in to the chosen household and remembers the list for switching', async () => {
    const { medplum, post, processCode } = client(undefined);
    const households = [
      { projectId: 'p-lee', name: 'The Lee family', membershipId: 'm-lee' },
      { projectId: 'p-doe', name: 'The Doe family', membershipId: 'm-doe' },
    ];
    await finishSignIn(medplum, 'l1', 'm-lee', households);
    expect(post).toHaveBeenCalledWith('auth/profile', { login: 'l1', profile: 'm-lee' });
    expect(processCode).toHaveBeenCalledWith('c2');
    const saved = JSON.parse(localStorage.getItem('boshi.households') ?? '[]') as unknown[];
    expect(saved).toHaveLength(2);
    expect(JSON.stringify(saved)).not.toContain('m-lee');
  });
});

describe('signIn', () => {
  it('picks the household opened last without asking (for setup and invite links)', async () => {
    localStorage.setItem('boshi.lastHousehold', 'p-lee');
    const { medplum, post } = client([doe, lee]);
    await signIn(medplum, credentials);
    expect(post).toHaveBeenCalledWith('auth/profile', { login: 'l1', profile: 'm-lee' });
  });

  it('remembers the household it signed in to', async () => {
    const { medplum } = client(undefined, 'c1');
    await signIn(medplum, credentials);
    expect(localStorage.getItem('boshi.lastHousehold')).toBe(medplum.getProject()?.id);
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
