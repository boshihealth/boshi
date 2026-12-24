import { MockClient } from '@medplum/mock';
import type { Patient, Project, ProjectMembership, User } from '@medplum/fhirtypes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildPeople,
  describeInvite,
  describeSharing,
  invitePerson,
  inviteToOtherHousehold,
  resendInvite,
  resetPassword,
  validateInvite,
  whyCannotRemove,
  type InviteInput,
  type Person,
} from './people.ts';
import type { SharingPolicies } from './sharing.ts';

/** The address a fetch call was made to. */
function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

const policies: SharingPolicies = {
  everyone: { reference: 'AccessPolicy/practitioner-default' },
  admin: { reference: 'AccessPolicy/admin-default' },
  oneMember: { reference: 'AccessPolicy/one-member' },
  sharedRecords: { reference: 'AccessPolicy/shared' },
};

const project: Project = {
  resourceType: 'Project',
  id: 'p1',
  name: 'Doe Family',
  owner: { reference: 'User/u-john' },
};

const membership = (
  id: string,
  user: string,
  profile: string,
  extra: Partial<ProjectMembership> = {},
) =>
  ({
    resourceType: 'ProjectMembership',
    id,
    project: { reference: 'Project/p1' },
    user: { reference: user, display: `${user}@example.com` },
    profile: { reference: profile, display: profile },
    ...extra,
  }) satisfies ProjectMembership;

const patient = (id: string, given: string): Patient => ({
  resourceType: 'Patient',
  id,
  name: [{ given: [given], family: 'Doe' }],
});

const john = membership('m-john', 'User/u-john', 'Practitioner/pr-john', {
  admin: true,
  accessPolicy: policies.admin,
});
const jane = membership('m-jane', 'User/u-jane', 'Patient/jane', {
  access: [{ policy: policies.everyone }],
});
const client = membership('m-app', 'ClientApplication/c1', 'ClientApplication/c1');
const janeUser: User = {
  resourceType: 'User',
  id: 'u-jane',
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'jane@example.com',
};

describe('buildPeople', () => {
  const people = buildPeople({
    memberships: [jane, client, john],
    users: [janeUser],
    patients: [patient('jane', 'Jane'), patient('mei', 'Mei')],
    project,
    logins: [
      { membershipId: 'm-john', joined: true, canSendLink: true },
      {
        membershipId: 'm-jane',
        joined: false,
        invite: { expiresAt: '2026-12-31T12:00:00Z', expired: false },
        canSendLink: true,
      },
    ],
    myMembershipId: 'm-john',
    policies,
  });

  it('lists people (not apps), you first', () => {
    expect(people.map((p) => p.name)).toEqual(['Practitioner/pr-john', 'Jane Doe']);
  });

  it("marks someone who hasn't chosen a password as pending, with their invite's expiry", () => {
    expect(people[1]).toMatchObject({
      email: 'jane@example.com',
      pending: true,
      canSendLink: true,
      invite: { expired: false },
      patientId: 'jane',
      sharing: { kind: 'everyone' },
    });
    const other = people[1];
    expect(other && describeInvite(other)).toBe('Invite expires Dec 31');
    expect(other && describeInvite({ ...other, invite: { expired: true } })).toBe('Invite expired');
  });

  it('shows nobody as pending, and offers no links, without login status', () => {
    const withoutStatus = buildPeople({
      memberships: [jane],
      users: [janeUser],
      patients: [],
      project,
    });
    expect(withoutStatus[0]).toMatchObject({ pending: false, canSendLink: false });
  });

  it('marks the owner, who has joined', () => {
    expect(people[0]).toMatchObject({ isYou: true, isOwner: true, admin: true, pending: false });
  });

  it("won't remove yourself, the owner or the last admin", () => {
    const [me, other] = people;
    expect(me && whyCannotRemove(me, people)).toMatch(/yourself/);
    expect(other && whyCannotRemove(other, people)).toBeUndefined();
    expect(
      other && whyCannotRemove({ ...other, admin: true }, [{ ...other, admin: true }]),
    ).toMatch(/at least one admin/);
  });

  it('describes who someone sees', () => {
    const other = people[1];
    if (!other) throw new Error('missing');
    const patients = [patient('jane', 'Jane'), patient('mei', 'Mei')];
    expect(
      describeSharing({ ...other, sharing: { kind: 'some', patientIds: ['mei'] } }, patients),
    ).toBe('Sees Jane Doe and Mei Doe');
  });
});

describe('validateInvite', () => {
  const ok: InviteInput = {
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane@example.com',
    member: { kind: 'existing', patientId: 'jane' },
    admin: false,
    sharing: { kind: 'everyone' },
  };
  it('needs a last name (Medplum requires one for a login) and an email', () => {
    expect(validateInvite(ok)).toBeUndefined();
    expect(validateInvite({ ...ok, lastName: ' ' })).toMatch(/last name/);
    expect(validateInvite({ ...ok, email: 'jane' })).toMatch(/email/);
  });
});

const janeInvite: InviteInput = {
  firstName: ' Jane ',
  lastName: 'Doe',
  email: 'Jane@Example.com',
  member: { kind: 'existing', patientId: 'jane' },
  admin: false,
  sharing: { kind: 'some', patientIds: ['mei'] },
};

/** Stands in for the accounts service: records calls, answers with `reply`. */
function accountsService(
  reply: (path: string, body: unknown) => { status: number; body: unknown },
) {
  const calls: { path: string; method: string; auth: string | null; body: unknown }[] = [];
  const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const body: unknown = init?.body ? JSON.parse(init.body as string) : undefined;
    const path = urlOf(input);
    calls.push({
      path,
      method: init?.method ?? 'GET',
      auth: new Headers(init?.headers).get('authorization'),
      body,
    });
    const answer = reply(path, body);
    return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(MockClient.prototype, 'getAccessToken').mockReturnValue('test-token');
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const link = {
  url: 'https://boshi.example/setpassword/r1/s1?email=jane%40example.com',
  expiresAt: '2026-12-31T12:00:00Z',
};

describe('invitePerson', () => {
  it('asks the accounts service for a login whose profile is their own Patient, with their own token', async () => {
    const medplum = new MockClient();
    const calls = accountsService(() => ({
      status: 200,
      body: { kind: 'link', membershipId: 'm-new', link },
    }));

    const result = await invitePerson(medplum, janeInvite, policies);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: '/api/accounts/invites', method: 'POST' });
    expect(calls[0]?.auth).toBe('Bearer test-token');
    expect(calls[0]?.body).toEqual({
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
      patientId: 'jane',
      admin: false,
      access: [
        { policy: policies.sharedRecords },
        {
          policy: policies.oneMember,
          parameter: [{ name: 'patient', valueReference: { reference: 'Patient/jane' } }],
        },
        {
          policy: policies.oneMember,
          parameter: [{ name: 'patient', valueReference: { reference: 'Patient/mei' } }],
        },
      ],
    });
    expect(result).toEqual({ kind: 'link', membershipId: 'm-new', link });
  });

  it('adds a new family member first', async () => {
    const medplum = new MockClient();
    const create = vi
      .spyOn(medplum, 'createResource')
      .mockResolvedValue({ resourceType: 'Patient', id: 'new-1' } as never);
    const calls = accountsService(() => ({
      status: 200,
      body: { kind: 'existing', membershipId: 'm-new' },
    }));
    const result = await invitePerson(
      medplum,
      { ...janeInvite, member: { kind: 'new', birthDate: '' } },
      policies,
    );
    expect(create).toHaveBeenCalled();
    expect(calls[0]?.body).toMatchObject({ patientId: 'new-1' });
    expect(result.kind).toBe('existing');
  });

  it('shows the service’s own message when it says no', async () => {
    const medplum = new MockClient();
    accountsService(() => ({
      status: 409,
      body: {
        error: 'conflict',
        message: 'Someone with this email can already sign in to this household.',
      },
    }));
    await expect(invitePerson(medplum, janeInvite, policies)).rejects.toThrow(
      'Someone with this email can already sign in to this household.',
    );
  });

  it('explains when the accounts service is not running', async () => {
    const medplum = new MockClient();
    accountsService(() => ({ status: 502, body: '' }));
    await expect(invitePerson(medplum, janeInvite, policies)).rejects.toThrow(
      /accounts service isn’t answering/,
    );
  });
});

describe('inviteToOtherHousehold', () => {
  it('adds them as a new member there, seeing only themselves until shared, with that household’s token', async () => {
    const other = new MockClient();
    vi.spyOn(other, 'readResource').mockResolvedValue({
      resourceType: 'Project',
      id: 'p2',
      defaultAccessPolicies: [
        { profileType: 'Practitioner', accessPolicy: policies.everyone },
        { profileType: 'Admin', accessPolicy: policies.admin },
      ],
    } as never);
    vi.spyOn(other, 'searchResources').mockResolvedValue(
      Object.assign([], { bundle: { resourceType: 'Bundle', type: 'searchset' } }) as never,
    );
    vi.spyOn(other, 'createResource').mockImplementation((r) =>
      Promise.resolve({ ...r, id: r.resourceType === 'Patient' ? 'jane-2' : 'policy' } as never),
    );
    const calls = accountsService(() => ({
      status: 200,
      body: { kind: 'link', membershipId: 'm-2', link },
    }));

    await inviteToOtherHousehold({ householdName: 'Grandparents', client: other }, janeInvite, '');

    const body = calls[0]?.body as {
      patientId: string;
      access: { parameter?: { valueReference?: { reference?: string } }[] }[];
    };
    expect(body).toMatchObject({ email: 'jane@example.com', patientId: 'jane-2', admin: false });
    expect(body.access.map((a) => a.parameter?.[0]?.valueReference?.reference)).toEqual([
      undefined,
      'Patient/jane-2',
    ]);
  });
});

describe('resendInvite and resetPassword', () => {
  const person = { membership: jane } as Person;

  it('ask the accounts service for a new link for that membership', async () => {
    const medplum = new MockClient();
    const calls = accountsService(() => ({ status: 200, body: { link } }));
    await expect(resendInvite(medplum, person)).resolves.toEqual(link);
    await expect(resetPassword(medplum, person)).resolves.toEqual(link);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/accounts/memberships/m-jane/invite',
      'POST /api/accounts/memberships/m-jane/password-reset',
    ]);
  });
});
