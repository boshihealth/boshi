import { MockClient } from '@medplum/mock';
import type {
  Patient,
  Project,
  ProjectMembership,
  User,
  UserSecurityRequest,
} from '@medplum/fhirtypes';
import { describe, expect, it, vi } from 'vitest';
import {
  buildPasswordUrl,
  buildPeople,
  describeSharing,
  invitePerson,
  pickUsableRequest,
  validateInvite,
  whyCannotRemove,
  type InviteInput,
} from './people.ts';
import type { SharingPolicies } from './sharing.ts';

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
    myMembershipId: 'm-john',
    policies,
  });

  it('lists people (not apps), you first', () => {
    expect(people.map((p) => p.name)).toEqual(['Practitioner/pr-john', 'Jane Doe']);
  });

  it("marks someone who hasn't chosen a password as pending", () => {
    expect(people[1]).toMatchObject({
      email: 'jane@example.com',
      pending: true,
      householdLogin: true,
      patientId: 'jane',
      sharing: { kind: 'everyone' },
    });
  });

  it('marks the owner, who is not pending (their login is not the household’s)', () => {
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

describe('pickUsableRequest', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  const req = (id: string, extra: Partial<UserSecurityRequest>): UserSecurityRequest => ({
    resourceType: 'UserSecurityRequest',
    id,
    user: { reference: 'User/u-jane' },
    secret: `s-${id}`,
    type: 'invite',
    expiresAt: '2026-12-30T12:00:00Z',
    meta: { lastUpdated: '2026-12-23T10:00:00Z' },
    ...extra,
  });

  it('picks the newest link that is unused and not expired', () => {
    const picked = pickUsableRequest(
      [
        req('old', { meta: { lastUpdated: '2026-12-20T10:00:00Z' } }),
        req('used', { used: true, meta: { lastUpdated: '2026-12-23T11:00:00Z' } }),
        req('expired', { expiresAt: '2026-12-23T11:00:00Z' }),
        req('new', { meta: { lastUpdated: '2026-12-22T10:00:00Z' } }),
      ],
      now,
    );
    expect(picked?.id).toBe('new');
  });
});

describe('buildPasswordUrl', () => {
  it('points at our set-password page and carries the household and email', () => {
    expect(buildPasswordUrl('https://boshi.example', 'r1', 'sec', 'p1', 'jane@example.com')).toBe(
      'https://boshi.example/setpassword/r1/sec?household=p1&email=jane%40example.com',
    );
  });
});

describe('invitePerson', () => {
  it('invites an existing member as a login whose profile is their own Patient, and returns a link', async () => {
    const medplum = new MockClient();
    const projectId = medplum.getProject()?.id ?? '';
    const invite = vi
      .spyOn(medplum, 'invite')
      .mockResolvedValue(membership('m-new', 'User/u-new', 'Patient/jane'));
    vi.spyOn(medplum, 'searchResources').mockResolvedValue(
      Object.assign(
        [
          {
            resourceType: 'UserSecurityRequest',
            id: 'r1',
            secret: 'sec',
            type: 'invite',
            user: { reference: 'User/u-new' },
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          },
        ],
        { bundle: { resourceType: 'Bundle', type: 'searchset' } },
      ) as never,
    );

    const { link } = await invitePerson(
      medplum,
      {
        firstName: ' Jane ',
        lastName: 'Doe',
        email: 'Jane@Example.com',
        member: { kind: 'existing', patientId: 'jane' },
        admin: false,
        sharing: { kind: 'some', patientIds: ['mei'] },
      },
      policies,
      'https://boshi.example',
    );

    expect(invite).toHaveBeenCalledWith(projectId, {
      resourceType: 'Patient',
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
      sendEmail: false,
      membership: {
        profile: { reference: 'Patient/jane' },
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
      },
    });
    expect(link.url).toBe(
      `https://boshi.example/setpassword/r1/sec?household=${projectId}&email=jane%40example.com`,
    );
  });

  it('explains when the email can already sign in', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'invite').mockRejectedValue(
      new Error('User is already a member of this project'),
    );
    await expect(
      invitePerson(
        medplum,
        {
          firstName: 'Jane',
          lastName: 'Doe',
          email: 'jane@example.com',
          member: { kind: 'existing', patientId: 'jane' },
          admin: false,
          sharing: { kind: 'everyone' },
        },
        policies,
      ),
    ).rejects.toThrow('Someone with this email can already sign in to this household.');
  });
});
