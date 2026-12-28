import { PERSON_ID_SYSTEM, personIdOf } from '@boshi/fhir-model';
import type { Login, Patient, Project, ProjectMembership, User } from '@medplum/fhirtypes';
import { describe, expect, it, vi } from 'vitest';
import { AccountsError, authorizeCaller, type Context } from './accounts.ts';
import { FakeMedplum } from './fake-medplum.ts';
import {
  cancelHandOver,
  handOverStatus,
  parseHandOver,
  startHandOver,
  type HandOverRequest,
} from './hand-over.ts';
import { authorizeSelf, myHouseholds } from './linked.ts';

const ID = [{ system: PERSON_ID_SYSTEM, value: 'olive-person' }];

/** Olive set up the Doe household, signs in as its John Doe, and is in the Lee household too. */
function world() {
  const medplum = new FakeMedplum();
  const access = [
    { profileType: 'Admin' as const, accessPolicy: { reference: 'AccessPolicy/admin' } },
  ];
  const owner = { reference: 'User/olive' };
  medplum.put({ resourceType: 'Project', id: 'doe', owner, defaultAccessPolicies: access });
  medplum.put({ resourceType: 'Project', id: 'lee', name: 'Lee', owner });
  const olive = { userId: 'olive', email: 'olive@example.com', admin: true, joined: true };
  const inDoe = medplum.addPerson({ household: 'doe', ...olive });
  const inLee = medplum.addPerson({ household: 'lee', ...olive });
  const john = inDoe.profile.reference ?? '';
  const name = [{ given: ['John'], family: 'Doe' }];
  medplum.put({ ...(medplum.resources.get(john) as Patient), name, identifier: ID }, 'doe');
  const oliveInLee = medplum.resources.get(inLee.profile.reference ?? '') as Patient;
  medplum.put({ ...oliveInLee, identifier: ID }, 'lee');
  const sam = medplum.addPerson({
    household: 'doe',
    userId: 'sam',
    email: 'sam@example.com',
    joined: true,
  });
  medplum.signIn('olive', inDoe);
  medplum.signIn('sam', sam);

  const ctx: Context = { api: medplum, webOrigin: 'https://boshi.example' };
  const idOf = (reference: string | undefined) => reference?.slice('Patient/'.length) ?? '';
  return {
    medplum,
    ctx,
    inDoe,
    inLee,
    sam,
    john: idOf(john),
    samId: idOf(sam.profile.reference),
    status: async (token = 'olive') => handOverStatus(ctx, await authorizeCaller(medplum, token)),
    start: async (input: HandOverRequest, token = 'olive') =>
      startHandOver(ctx, await authorizeCaller(medplum, token), input),
    cancel: async () => {
      await cancelHandOver(ctx, await authorizeCaller(medplum, 'olive'));
    },
    open: async (token: string) => myHouseholds(ctx, await authorizeSelf(medplum, token)),
    membership: (id: string) =>
      medplum.resources.get(`ProjectMembership/${id}`) as
        (ProjectMembership & { id: string }) | undefined,
    owner: () => (medplum.resources.get('Project/doe') as Project).owner?.reference,
    personId: (patientId: string) =>
      personIdOf(medplum.resources.get(`Patient/${patientId}`) as Patient),
  };
}

async function handedToJohn() {
  const w = world();
  const result = await w.start({ patientId: w.john, email: 'john@example.com' });
  const john = w.membership(result.membershipId);
  if (!john) {
    throw new Error('no membership');
  }
  w.medplum.signIn('john', john);
  return { ...w, result, johnsLogin: john };
}

describe('handing over the member the owner signed in as', () => {
  it('changes nothing for the owner until the new admin opens the household', async () => {
    const w = await handedToJohn();
    expect(w.result.kind).toBe('link');
    expect(w.johnsLogin.admin).toBe(true);
    expect(w.johnsLogin.access).toEqual([{ policy: { reference: 'AccessPolicy/admin' } }]);
    expect(await w.status()).toEqual({
      allowed: true,
      pending: {
        membershipId: w.johnsLogin.id,
        name: 'John Doe',
        email: 'john@example.com',
        joined: false,
      },
    });
    // The owner opening it finishes nothing.
    expect((await w.open('olive')).tookOver).toBeUndefined();
    expect(w.owner()).toBe('User/olive');
    expect(w.membership(w.inDoe.id)).toBeDefined();
  });

  it('then makes them the owner, and ends the earlier owner’s access and link', async () => {
    const w = await handedToJohn();
    const sessions = [w.inDoe, w.inLee].map((m) =>
      w.medplum.put<Login>({
        resourceType: 'Login',
        user: m.user,
        membership: { reference: `ProjectMembership/${m.id}` },
        authMethod: 'password',
        authTime: '2026-12-24T12:00:00Z',
      }),
    );
    expect((await w.open('john')).tookOver).toBe(true);
    expect(w.owner()).toBe(w.johnsLogin.user.reference);
    expect(w.membership(w.inDoe.id)).toBeUndefined();
    const ended = sessions.map((l) => (w.medplum.resources.get(`Login/${l.id}`) as Login).revoked);
    expect(ended).toEqual([true, undefined]);
    // Their login and other household stay.
    const olive = w.medplum.resources.get('User/olive') as User;
    expect(olive.extension).toBeUndefined();
    expect(w.membership(w.inLee.id)).toBeDefined();
    // John is no longer the same person as Olive.
    const lee = w.inLee.profile.reference?.slice('Patient/'.length) ?? '';
    expect(w.personId(lee)).toBe('olive-person');
    expect(w.personId(w.john)).toBeDefined();
    expect(w.personId(w.john)).not.toBe('olive-person');
    expect((await w.open('john')).tookOver).toBeUndefined();
  });

  it('finishes on the next try after stopping half-way', async () => {
    const w = await handedToJohn();
    const patch = w.medplum.patch.bind(w.medplum);
    const spy = vi.spyOn(w.medplum, 'patch').mockImplementation((type, id, operations) => {
      return type === 'Project'
        ? Promise.reject(new Error('Medplum stopped'))
        : patch(type, id, operations);
    });
    await expect(w.open('john')).rejects.toThrow('Medplum stopped');
    spy.mockRestore();
    expect((await w.open('john')).tookOver).toBe(true);
    expect(w.owner()).toBe(w.johnsLogin.user.reference);
  });

  it('can be cancelled, which takes the new login’s access away', async () => {
    const w = await handedToJohn();
    await w.cancel();
    expect(await w.status()).toEqual({ allowed: true });
    expect(w.membership(w.johnsLogin.id)).toBeUndefined();
    expect(w.owner()).toBe('User/olive');
    await w.cancel();
  });

  it('is off once the new login’s access was removed under Users', async () => {
    const w = await handedToJohn();
    await w.medplum.delete('ProjectMembership', w.johnsLogin.id);
    expect(await w.status()).toEqual({ allowed: true });
    await w.start({ patientId: w.john, email: 'john2@example.com' });
    expect((await w.status()).pending?.email).toBe('john2@example.com');
  });
});

describe('handing over to someone who can already sign in', () => {
  it('makes them an admin when they next open it, and keeps the owner’s own person ID', async () => {
    const w = world();
    expect((await w.start({ patientId: w.samId })).kind).toBe('existing');
    expect(w.membership(w.sam.id)?.admin).toBe(false);
    expect((await w.open('sam')).tookOver).toBe(true);
    expect(w.membership(w.sam.id)?.admin).toBe(true);
    expect(w.owner()).toBe('User/sam');
    expect(w.membership(w.inDoe.id)).toBeUndefined();
    // A different family member: John's record was, and is, Olive's.
    expect(w.personId(w.john)).toBe('olive-person');
  });

  it('leaves them as they were when cancelled', async () => {
    const w = world();
    await w.start({ patientId: w.samId });
    await w.cancel();
    expect(w.membership(w.sam.id)?.admin).toBe(false);
    expect((await w.open('sam')).tookOver).toBeUndefined();
  });
});

describe('who can hand over what', () => {
  it('is only the owner, not another admin', async () => {
    const w = world();
    w.medplum.put({ ...w.sam, admin: true }, 'doe');
    expect(await w.status('sam')).toEqual({ allowed: false });
    await expect(w.start({ patientId: w.john, email: 'a@example.com' }, 'sam')).rejects.toThrow(
      /set up this household/,
    );
  });

  it('needs an email that isn’t the owner’s, and a member of this household', async () => {
    const w = world();
    const lee = w.inLee.profile.reference?.slice('Patient/'.length) ?? '';
    await expect(w.start({ patientId: w.john })).rejects.toThrow('Add their email address.');
    await expect(w.start({ patientId: w.john, email: 'olive@example.com' })).rejects.toBeInstanceOf(
      AccountsError,
    );
    await expect(w.start({ patientId: lee, email: 'a@example.com' })).rejects.toThrow(
      /isn’t in this household/,
    );
    expect(await w.status()).toEqual({ allowed: true });
  });

  it('is one at a time', async () => {
    const w = await handedToJohn();
    await expect(w.start({ patientId: w.samId })).rejects.toThrow(/already being handed over/);
  });

  it('checks what the web app sends', () => {
    expect(parseHandOver({ patientId: 'p1' })).toEqual({ patientId: 'p1' });
    expect(parseHandOver({ patientId: 'p1', email: ' John@Example.com ' }).email).toBe(
      'john@example.com',
    );
    for (const bad of [undefined, {}, { patientId: '../x' }, { patientId: 'p1', email: 'x' }]) {
      expect(() => parseHandOver(bad)).toThrow(AccountsError);
    }
  });
});
