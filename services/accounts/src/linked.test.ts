import { PERSON_ID_SYSTEM, personIdOf } from '@boshi/fhir-model';
import type { Patient, ProjectMembership } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { AccountsError, authorizeCaller, createInvite, type Context } from './accounts.ts';
import { FakeMedplum } from './fake-medplum.ts';
import { authorizeSelf, linkPerson, myHouseholds, runsServer, syncMyDetails } from './linked.ts';

/** Two households, Doe and Lee. Dan is a member of both (one login); Ann is Doe's admin. */
function world() {
  const medplum = new FakeMedplum();
  medplum.put({ resourceType: 'Project', id: 'doe', name: 'Doe' });
  medplum.put({ resourceType: 'Project', id: 'lee', name: 'Lee' });
  const ann = medplum.addPerson({
    household: 'doe',
    userId: 'ann',
    email: 'ann@example.com',
    admin: true,
    joined: true,
  });
  const danInLee = medplum.addPerson({
    household: 'lee',
    userId: 'dan',
    email: 'dan@example.com',
    joined: true,
  });
  const danInDoe = medplum.addPerson({
    household: 'doe',
    userId: 'dan',
    email: 'dan@example.com',
    joined: true,
  });
  medplum.signIn('ann-token', ann);
  medplum.signIn('dan-doe-token', danInDoe);
  const ctx: Context = { api: medplum, webOrigin: 'https://boshi.example' };
  return { medplum, ctx, ann, danInLee, danInDoe };
}

const patientOf = (medplum: FakeMedplum, membership: ProjectMembership) =>
  medplum.resources.get(membership.profile.reference ?? '') as Patient;

async function rejects(promise: Promise<unknown>, status: number) {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AccountsError);
  expect((err as AccountsError).status).toBe(status);
}

describe('runsServer', () => {
  it('is true only for the installer’s login, not for every household admin', async () => {
    const w = world();
    const runs = async () => runsServer(w.ctx, await authorizeSelf(w.medplum, 'ann-token'));
    expect(await runs()).toBe(false);
    w.medplum.put({ resourceType: 'Project', id: 'admin', name: 'Super Admin', superAdmin: true });
    // Someone else runs it.
    w.medplum.addPerson({ household: 'admin', userId: 'dan', email: 'dan@example.com' });
    expect(await runs()).toBe(false);
    const former = { household: 'admin', userId: 'ann', email: 'ann@example.com' };
    w.medplum.addPerson({ ...former, active: false });
    expect(await runs()).toBe(false);
    w.medplum.addPerson(former);
    expect(await runs()).toBe(true);
  });
});

describe('linkPerson', () => {
  it('gives every member record of one login the same new person ID', async () => {
    const w = world();
    const result = await linkPerson(w.medplum, 'User/dan', () => 'person-1');
    expect(result.personId).toBe('person-1');
    expect(result.households.map((h) => h.name)).toEqual(['Doe', 'Lee']);
    expect(personIdOf(patientOf(w.medplum, w.danInDoe))).toBe('person-1');
    expect(personIdOf(patientOf(w.medplum, w.danInLee))).toBe('person-1');
    // Ann's record is someone else's: untouched.
    expect(personIdOf(patientOf(w.medplum, w.ann))).toBeUndefined();
  });

  it('keeps an ID the person already has, and other identifiers, and is safe to repeat', async () => {
    const w = world();
    const lee = patientOf(w.medplum, w.danInLee);
    const mrn = { system: 'urn:mrn', value: '7' };
    w.medplum.put(
      { ...lee, identifier: [mrn, { system: PERSON_ID_SYSTEM, value: 'kept' }] },
      'lee',
    );
    await linkPerson(w.medplum, 'User/dan', () => 'unused');
    expect(personIdOf(patientOf(w.medplum, w.danInDoe))).toBe('kept');
    expect(patientOf(w.medplum, w.danInLee).identifier).toContainEqual(mrn);

    const before = patientOf(w.medplum, w.danInDoe).meta?.lastUpdated;
    await linkPerson(w.medplum, 'User/dan', () => 'unused');
    expect(patientOf(w.medplum, w.danInDoe).meta?.lastUpdated).toBe(before);
  });

  it('leaves out turned-off memberships and Medplum’s admin project', async () => {
    const w = world();
    w.medplum.put({ resourceType: 'Project', id: 'admin', name: 'Super Admin', superAdmin: true });
    w.medplum.addPerson({ household: 'admin', userId: 'dan', email: 'dan@example.com' });
    w.medplum.put({ ...w.danInLee, active: false }, 'lee');
    const { households } = await linkPerson(w.medplum, 'User/dan', () => 'p');
    expect(households.map((h) => h.name)).toEqual(['Doe']);
  });
});

describe('authorizeSelf', () => {
  it('lets any family member with a login in, not just admins', async () => {
    const w = world();
    const self = await authorizeSelf(w.medplum, 'dan-doe-token');
    expect(self).toEqual({
      householdId: 'doe',
      membershipId: w.danInDoe.id,
      userRef: 'User/dan',
      patientId: w.danInDoe.profile.reference?.slice('Patient/'.length),
    });
    // The admin routes still say no to Dan.
    await rejects(authorizeCaller(w.medplum, 'dan-doe-token'), 403);
  });

  it('rejects a bad token and a turned-off membership', async () => {
    const w = world();
    await rejects(authorizeSelf(w.medplum, ''), 401);
    await rejects(authorizeSelf(w.medplum, 'nope'), 401);
    w.medplum.put({ ...w.danInDoe, active: false }, 'doe');
    await rejects(authorizeSelf(w.medplum, 'dan-doe-token'), 403);
  });
});

describe('myHouseholds', () => {
  it('lists the person’s households, marking the open one', async () => {
    const w = world();
    const self = await authorizeSelf(w.medplum, 'dan-doe-token');
    const { households } = await myHouseholds(w.ctx, self);
    expect(households.map((h) => [h.name, h.current])).toEqual([
      ['Doe', true],
      ['Lee', false],
    ]);
  });
});

describe('syncMyDetails', () => {
  it('copies their own name, birth date and sex to their other households', async () => {
    const w = world();
    const doe = patientOf(w.medplum, w.danInDoe);
    const lee = patientOf(w.medplum, w.danInLee);
    w.medplum.put(
      {
        ...doe,
        name: [{ given: ['Daniel'], family: 'Doe' }],
        birthDate: '1990-04-02',
        gender: 'male',
        telecom: [{ system: 'phone', value: '555' }],
      },
      'doe',
    );
    w.medplum.put({ ...lee, name: [{ given: ['Dan'] }], gender: 'other' }, 'lee');
    const self = await authorizeSelf(w.medplum, 'dan-doe-token');

    expect(await syncMyDetails(w.ctx, self)).toEqual({ updated: ['Lee'] });
    const synced = patientOf(w.medplum, w.danInLee);
    expect(synced.name).toEqual([{ given: ['Daniel'], family: 'Doe' }]);
    expect(synced.birthDate).toBe('1990-04-02');
    expect(synced.gender).toBe('male');
    // Only those details travel.
    expect(synced.telecom).toBeUndefined();

    expect(await syncMyDetails(w.ctx, self)).toEqual({ updated: [] });
  });

  it('clears a detail they removed', async () => {
    const w = world();
    w.medplum.put({ ...patientOf(w.medplum, w.danInLee), birthDate: '1990-04-02' }, 'lee');
    const self = await authorizeSelf(w.medplum, 'dan-doe-token');
    await syncMyDetails(w.ctx, self);
    expect(patientOf(w.medplum, w.danInLee).birthDate).toBeUndefined();
  });

  it('needs a login linked to a family member', async () => {
    const w = world();
    const self = await authorizeSelf(w.medplum, 'dan-doe-token');
    await rejects(syncMyDetails(w.ctx, { ...self, patientId: undefined }), 400);
  });
});

describe('invites', () => {
  it('links the family member an existing login is invited as to their other households', async () => {
    const w = world();
    await linkPerson(w.medplum, 'User/ann', () => 'ann-person');
    w.medplum.put({ resourceType: 'Project', id: 'kim', name: 'Kim' });
    const kimAdmin = w.medplum.addPerson({
      household: 'kim',
      userId: 'kay',
      email: 'kay@example.com',
      admin: true,
      joined: true,
    });
    w.medplum.signIn('kay-token', kimAdmin);
    const annInKim = w.medplum.put<Patient>({ resourceType: 'Patient' }, 'kim');
    const caller = await authorizeCaller(w.medplum, 'kay-token');

    const result = await createInvite(w.ctx, caller, {
      firstName: 'Ann',
      lastName: 'Doe',
      email: 'ann@example.com',
      patientId: annInKim.id,
      admin: false,
      access: [],
    });
    expect(result.kind).toBe('existing');
    expect(personIdOf(w.medplum.resources.get(`Patient/${annInKim.id}`) as Patient)).toBe(
      'ann-person',
    );
  });
});
