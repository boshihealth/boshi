import type { LoginState, MedplumClientOptions } from '@medplum/core';
import type { ProjectMembership } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clientForHousehold,
  householdsFromMemberships,
  isLoginFresh,
  knownHouseholds,
  rememberHouseholds,
  savedLoginFor,
  switchHousehold,
} from './households.ts';

const membership = (
  id: string,
  projectId: string,
  name: string,
  profile: string,
): Pick<ProjectMembership, 'id' | 'project' | 'profile'> => ({
  id,
  project: { reference: `Project/${projectId}`, display: name },
  profile: { reference: profile },
});

/** A JWT-shaped token that runs out at `exp` (seconds). */
const token = (exp: number) => `x.${btoa(JSON.stringify({ exp })).replace(/=+$/, '')}.y`;
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

const login = (projectId: string, profile: string, exp = inAnHour()): LoginState => ({
  project: { reference: `Project/${projectId}`, display: projectId },
  profile: { reference: profile },
  accessToken: token(exp),
  refreshToken: token(exp),
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('householdsFromMemberships', () => {
  it("leaves out Medplum's admin project and keeps one entry per household", () => {
    const result = householdsFromMemberships([
      membership('m-admin', 'p-admin', 'Super Admin', 'Practitioner/a'),
      membership('m-old', 'p-doe', 'Doe Family', 'Practitioner/b'),
      membership('m-me', 'p-doe', 'Doe Family', 'Patient/jane'),
      membership('m-lee', 'p-lee', 'Lee Family', 'Patient/jane-2'),
    ]);
    expect(result).toEqual([
      { projectId: 'p-doe', name: 'Doe Family', membershipId: 'm-me', profile: 'Patient/jane' },
      { projectId: 'p-lee', name: 'Lee Family', membershipId: 'm-lee', profile: 'Patient/jane-2' },
    ]);
  });
});

describe('knownHouseholds', () => {
  it('lists the remembered households and the open one, without membership IDs', () => {
    const medplum = new MockClient();
    rememberHouseholds([
      { projectId: 'p-lee', name: 'Lee Family', membershipId: 'm-lee', profile: 'Patient/x' },
    ]);
    const known = knownHouseholds(medplum);
    expect(known.map((h) => h.projectId)).toContain('p-lee');
    expect(known.map((h) => h.projectId)).toContain(medplum.getProject()?.id);
    expect(known.find((h) => h.projectId === 'p-lee')?.membershipId).toBeUndefined();
  });
});

describe('savedLoginFor', () => {
  it('only reuses a saved login for the same person (two parents can share a tablet)', () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'getLogins').mockReturnValue([
      login('p-lee', 'Patient/someone-else'),
      login('p-lee', 'Patient/jane-2'),
    ]);
    expect(
      savedLoginFor(medplum, { projectId: 'p-lee', name: 'Lee', profile: 'Patient/jane-2' })
        ?.profile.reference,
    ).toBe('Patient/jane-2');
    expect(
      savedLoginFor(medplum, { projectId: 'p-lee', name: 'Lee', profile: 'Patient/nobody' }),
    ).toBeUndefined();
    expect(savedLoginFor(medplum, { projectId: 'p-lee', name: 'Lee' })).toBeUndefined();
  });
});

describe('isLoginFresh', () => {
  it('needs an access or refresh token that has not run out', () => {
    expect(isLoginFresh(login('p', 'Patient/1'))).toBe(true);
    expect(isLoginFresh(login('p', 'Patient/1', 1000))).toBe(false);
    expect(
      isLoginFresh({ ...login('p', 'Patient/1'), accessToken: 'junk', refreshToken: '' }),
    ).toBe(false);
  });
});

describe('switchHousehold', () => {
  const lee = { projectId: 'p-lee', name: 'Lee Family', profile: 'Patient/jane-2' };

  it('opens a household with its saved login, no password needed', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'getLogins').mockReturnValue([login('p-lee', 'Patient/jane-2')]);
    const setActiveLogin = vi.spyOn(medplum, 'setActiveLogin').mockResolvedValue();
    vi.spyOn(medplum, 'getProject').mockReturnValue({ resourceType: 'Project', id: 'p-lee' });
    expect(await switchHousehold(medplum, lee)).toBe(true);
    expect(setActiveLogin).toHaveBeenCalledWith(login('p-lee', 'Patient/jane-2'));
    expect(localStorage.getItem('boshi.lastHousehold')).toBe('p-lee');
  });

  it('asks for the password when there is no usable saved login, without leaving', async () => {
    const medplum = new MockClient();
    const setActiveLogin = vi.spyOn(medplum, 'setActiveLogin');
    vi.spyOn(medplum, 'getLogins').mockReturnValue([login('p-lee', 'Patient/jane-2', 1000)]);
    expect(await switchHousehold(medplum, lee)).toBe(false);
    expect(setActiveLogin).not.toHaveBeenCalled();
  });
});

describe('clientForHousehold', () => {
  it('signs a second client in to the other household, leaving the open one alone', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'getLogins').mockReturnValue([login('p-lee', 'Patient/jane-2')]);
    const mainSwitch = vi.spyOn(medplum, 'setActiveLogin');
    const side = new MockClient();
    const sideSwitch = vi.spyOn(side, 'setActiveLogin').mockResolvedValue();
    vi.spyOn(side, 'getProject').mockReturnValue({ resourceType: 'Project', id: 'p-lee' });
    let options: MedplumClientOptions | undefined;
    const result = await clientForHousehold(
      medplum,
      { projectId: 'p-lee', name: 'Lee', profile: 'Patient/jane-2' },
      (o) => {
        options = o;
        return side;
      },
    );
    expect(result).toBe(side);
    expect(sideSwitch).toHaveBeenCalled();
    expect(mainSwitch).not.toHaveBeenCalled();
    // Its session stays in memory; saved logins are shared, so refreshed tokens are kept.
    const storage = options?.storage;
    storage?.setString('activeLogin', 'x');
    expect(localStorage.getItem('activeLogin')).toBeNull();
    storage?.setObject('logins', [login('p-lee', 'Patient/jane-2')]);
    expect(localStorage.getItem('logins')).toContain('p-lee');
  });
});
