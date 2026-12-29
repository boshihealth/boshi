import type { ProjectMembership, User, UserSecurityRequest } from '@medplum/fhirtypes';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  AccountsError,
  authorizeCaller,
  buildLink,
  createInvite,
  listLogins,
  parseInviteRequest,
  resendInvite,
  resetPassword,
  type Caller,
  type Context,
  type InviteRequest,
} from './accounts.ts';
import { FakeMedplum } from './fake-medplum.ts';

const NOW = new Date('2026-12-24T12:00:00Z');
const DAY = 86_400_000;

/**
 * Two households. Doe: Ann (admin), Bob (not admin, joined), Cat (invited, not joined).
 * Lee: Lou (admin). Dan is in both households, invited by Lou, not joined.
 */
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
  const bob = medplum.addPerson({
    household: 'doe',
    userId: 'bob',
    email: 'bob@example.com',
    joined: true,
  });
  const cat = medplum.addPerson({ household: 'doe', userId: 'cat', email: 'cat@example.com' });
  medplum.put<UserSecurityRequest>({
    resourceType: 'UserSecurityRequest',
    type: 'invite',
    user: { reference: 'User/cat' },
    secret: 'old-secret',
    expiresAt: new Date(NOW.getTime() + 3 * DAY).toISOString(),
  });
  const lou = medplum.addPerson({
    household: 'lee',
    userId: 'lou',
    email: 'lou@example.com',
    admin: true,
    joined: true,
  });
  const danInLee = medplum.addPerson({ household: 'lee', userId: 'dan', email: 'dan@example.com' });
  const danInDoe = medplum.addPerson({ household: 'doe', userId: 'dan', email: 'dan@example.com' });
  medplum.signIn('ann-token', ann);
  medplum.signIn('bob-token', bob);
  medplum.signIn('lou-token', lou);
  const ctx: Context = { api: medplum, webOrigin: 'https://boshi.example', now: () => NOW };
  return { medplum, ctx, ann, bob, cat, lou, danInLee, danInDoe };
}

type World = ReturnType<typeof world>;

async function rejects(promise: Promise<unknown>, status: number, code?: string) {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AccountsError);
  expect((err as AccountsError).status).toBe(status);
  if (code) {
    expect((err as AccountsError).code).toBe(code);
  }
}

describe('authorizeCaller', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('accepts a household admin, with the household from their token', async () => {
    await expect(authorizeCaller(w.medplum, 'ann-token')).resolves.toEqual({
      householdId: 'doe',
      membershipId: w.ann.id,
      userRef: 'User/ann',
    });
  });

  it('rejects a missing or bad token as not signed in', async () => {
    await rejects(authorizeCaller(w.medplum, ''), 401);
    await rejects(authorizeCaller(w.medplum, 'made-up'), 401);
  });

  it('rejects someone who is not an admin', async () => {
    await rejects(authorizeCaller(w.medplum, 'bob-token'), 403);
  });

  it('rejects an admin whose role was removed after signing in', async () => {
    w.medplum.put({ ...w.ann, admin: false }, 'doe');
    await rejects(authorizeCaller(w.medplum, 'ann-token'), 403);
  });

  it('rejects an admin whose access was turned off', async () => {
    w.medplum.put({ ...w.ann, active: false }, 'doe');
    await rejects(authorizeCaller(w.medplum, 'ann-token'), 403);
  });

  it('rejects software logins and the Super Admin project', async () => {
    w.medplum.tokens.set('bot', {
      userRef: 'ClientApplication/c1',
      projectId: 'doe',
      membershipId: w.ann.id,
      superAdminProject: false,
    });
    await rejects(authorizeCaller(w.medplum, 'bot'), 403);
    w.medplum.tokens.set('super', {
      userRef: 'User/ann',
      projectId: 'doe',
      membershipId: w.ann.id,
      superAdminProject: true,
    });
    await rejects(authorizeCaller(w.medplum, 'super'), 403);
  });

  it('rejects a token whose membership is not for that household or person', async () => {
    w.medplum.tokens.set('mixed', {
      userRef: 'User/ann',
      projectId: 'lee',
      membershipId: w.ann.id,
      superAdminProject: false,
    });
    await rejects(authorizeCaller(w.medplum, 'mixed'), 403);
    w.medplum.tokens.set('borrowed', {
      userRef: 'User/bob',
      projectId: 'doe',
      membershipId: w.ann.id,
      superAdminProject: false,
    });
    await rejects(authorizeCaller(w.medplum, 'borrowed'), 403);
  });
});

describe('createInvite', () => {
  let w: World;
  let caller: Caller;
  let input: InviteRequest;
  beforeEach(async () => {
    w = world();
    caller = await authorizeCaller(w.medplum, 'ann-token');
    const eve = w.medplum.put({ resourceType: 'Patient' }, 'doe');
    input = {
      firstName: 'Eve',
      lastName: 'Doe',
      email: 'eve@example.com',
      patientId: eve.id,
      admin: false,
      access: [],
    };
  });

  it('makes a server-level login and returns Medplum’s 7-day link on the web app', async () => {
    const result = await createInvite(w.ctx, caller, input);
    expect(result.kind).toBe('link');
    if (result.kind !== 'link') {
      return;
    }
    const url = new URL(result.link.url);
    expect(url.origin).toBe('https://boshi.example');
    expect(url.pathname).toMatch(/^\/setpassword\/id-\d+\/medplum-secret$/);
    expect(url.searchParams.get('email')).toBe('eve@example.com');
    const membership = await w.medplum.read<ProjectMembership>(
      'ProjectMembership',
      result.membershipId,
    );
    expect(membership?.project.reference).toBe('Project/doe');
    expect(membership?.profile.reference).toBe(`Patient/${input.patientId}`);
  });

  it('says so when the email already has a password on this server', async () => {
    const result = await createInvite(w.ctx, caller, { ...input, email: 'lou@example.com' });
    expect(result.kind).toBe('existing');
  });

  it('does not hand out a link for a login that is waiting in a household the admin doesn’t run', async () => {
    const dan = w.medplum.put({ resourceType: 'Patient' }, 'doe');
    // Dan is already in Doe in this world; take him out first so the invite can add him again.
    w.medplum.resources.delete(`ProjectMembership/${w.danInDoe.id}`);
    const result = await createInvite(w.ctx, caller, {
      ...input,
      patientId: dan.id,
      email: 'dan@example.com',
    });
    expect(result.kind).toBe('pending-elsewhere');
  });

  it('refuses a family member from another household', async () => {
    const theirs = w.medplum.put({ resourceType: 'Patient' }, 'lee');
    await rejects(createInvite(w.ctx, caller, { ...input, patientId: theirs.id }), 400);
    await rejects(createInvite(w.ctx, caller, { ...input, patientId: 'missing' }), 400);
  });

  it('refuses a family member who already has a login', async () => {
    await rejects(
      createInvite(w.ctx, caller, {
        ...input,
        patientId: w.bob.profile.reference?.slice('Patient/'.length) ?? '',
      }),
      409,
    );
  });

  it('refuses sharing settings that use another household’s access policy', async () => {
    const mine = w.medplum.put({ resourceType: 'AccessPolicy', name: 'mine' }, 'doe');
    const theirs = w.medplum.put({ resourceType: 'AccessPolicy', name: 'theirs' }, 'lee');
    await expect(
      createInvite(w.ctx, caller, {
        ...input,
        access: [{ policy: { reference: `AccessPolicy/${mine.id}` } }],
      }),
    ).resolves.toMatchObject({ kind: 'link' });
    const other = w.medplum.put({ resourceType: 'Patient' }, 'doe');
    await rejects(
      createInvite(w.ctx, caller, {
        ...input,
        email: 'other@example.com',
        patientId: other.id,
        access: [{ policy: { reference: `AccessPolicy/${theirs.id}` } }],
      }),
      400,
    );
  });

  it('turns Medplum’s "already a member" into a plain message', async () => {
    await rejects(createInvite(w.ctx, caller, { ...input, email: 'bob@example.com' }), 409);
  });
});

describe('parseInviteRequest', () => {
  const valid = {
    firstName: ' Eve ',
    lastName: 'Doe',
    email: 'Eve@Example.com',
    patientId: 'p1',
    admin: false,
    access: [
      {
        policy: { reference: 'AccessPolicy/a1' },
        parameter: [{ name: 'patient', valueReference: { reference: 'Patient/p1' } }],
      },
    ],
  };

  it('tidies names and email', () => {
    expect(parseInviteRequest(valid)).toMatchObject({
      firstName: 'Eve',
      email: 'eve@example.com',
      admin: false,
    });
  });

  it('rejects missing fields, a bad email, and odd sharing settings', () => {
    expect(() => parseInviteRequest({ ...valid, firstName: '' })).toThrow(/first name/);
    expect(() => parseInviteRequest({ ...valid, email: 'nope' })).toThrow(/email/);
    expect(() => parseInviteRequest({ ...valid, patientId: '../x' })).toThrow();
    expect(() => parseInviteRequest({ ...valid, admin: 'yes' })).toThrow();
    expect(() =>
      parseInviteRequest({ ...valid, access: [{ policy: { reference: 'Patient/x' } }] }),
    ).toThrow(/Sharing/);
    expect(() => parseInviteRequest(null)).toThrow();
  });
});

describe('resendInvite', () => {
  let w: World;
  let caller: Caller;
  beforeEach(async () => {
    w = world();
    caller = await authorizeCaller(w.medplum, 'ann-token');
  });

  it('makes a new 7-day link and retires the old one', async () => {
    const link = await resendInvite(w.ctx, caller, w.cat.id);
    expect(link.expiresAt).toBe(new Date(NOW.getTime() + 7 * 86_400_000).toISOString());
    const requests = w.medplum.all<UserSecurityRequest>('UserSecurityRequest');
    const old = requests.find((r) => r.secret === 'old-secret');
    expect(old?.used).toBe(true);
    const fresh = requests.filter((r) => !r.used && r.user.reference === 'User/cat');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.type).toBe('invite');
    expect(fresh[0]?.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(link.url).toBe(
      `https://boshi.example/setpassword/${fresh[0]?.id ?? ''}/${fresh[0]?.secret ?? ''}?email=cat%40example.com`,
    );
  });

  it('refuses someone who already joined', async () => {
    await rejects(resendInvite(w.ctx, caller, w.bob.id), 409, 'already_joined');
  });

  it('counts an old-style login that has signed in as joined', async () => {
    w.medplum.addLogin('cat', true);
    await rejects(resendInvite(w.ctx, caller, w.cat.id), 409, 'already_joined');
  });

  it('hides people in other households', async () => {
    await rejects(resendInvite(w.ctx, caller, w.danInLee.id), 404);
    await rejects(resendInvite(w.ctx, caller, 'no-such-id'), 404);
    await rejects(resendInvite(w.ctx, caller, '../../User'), 404);
  });

  it('refuses a login that also belongs to a household this admin doesn’t run', async () => {
    await rejects(resendInvite(w.ctx, caller, w.danInDoe.id), 403, 'other_household');
  });

  it('allows it when the admin runs every household the login is in', async () => {
    w.medplum.addPerson({
      household: 'lee',
      userId: 'ann',
      email: 'ann@example.com',
      admin: true,
    });
    await expect(resendInvite(w.ctx, caller, w.danInDoe.id)).resolves.toMatchObject({
      url: expect.stringContaining('/setpassword/') as unknown,
    });
  });
});

describe('resetPassword', () => {
  let w: World;
  let caller: Caller;
  beforeEach(async () => {
    w = world();
    caller = await authorizeCaller(w.medplum, 'ann-token');
  });

  it('makes a 24-hour reset link', async () => {
    const link = await resetPassword(w.ctx, caller, w.bob.id);
    expect(link.expiresAt).toBe(new Date(NOW.getTime() + 86_400_000).toISOString());
    const request = w.medplum
      .all<UserSecurityRequest>('UserSecurityRequest')
      .find((r) => r.user.reference === 'User/bob');
    expect(request?.type).toBe('reset');
    // Bob's password is unchanged until he uses the link.
    const bob = await w.medplum.read<User>('User', 'bob');
    expect(bob?.emailVerified).toBe(true);
  });

  it('is for admins of the household only', async () => {
    const bob = await w.medplum.me('bob-token');
    await rejects(
      resetPassword(
        w.ctx,
        { householdId: bob.projectId, membershipId: bob.membershipId, userRef: bob.userRef },
        w.ann.id,
      ),
      403,
    );
  });

  it('refuses members of other households, and the Super Admin login', async () => {
    await rejects(resetPassword(w.ctx, caller, w.lou.id), 404);
    // The installer's login is also the server's super admin: only they can reset it.
    w.medplum.put({ resourceType: 'Project', id: 'super', superAdmin: true });
    w.medplum.addPerson({ household: 'super', userId: 'bob', email: 'bob@example.com' });
    await rejects(resetPassword(w.ctx, caller, w.bob.id), 403, 'other_household');
  });

  it('refuses memberships without a person’s login', async () => {
    const bot = w.medplum.put<ProjectMembership>(
      {
        resourceType: 'ProjectMembership',
        project: { reference: 'Project/doe' },
        user: { reference: 'Bot/b1' },
        profile: { reference: 'Bot/b1' },
      },
      'doe',
    );
    await rejects(resetPassword(w.ctx, caller, bot.id), 400);
  });
});

describe('listLogins', () => {
  it('shows who has joined, invite expiry, and where the admin may send links', async () => {
    const w = world();
    const caller = await authorizeCaller(w.medplum, 'ann-token');
    const logins = await listLogins(w.ctx, caller);
    const byId = new Map(logins.map((l) => [l.membershipId, l]));
    expect(logins).toHaveLength(4);
    expect(byId.get(w.bob.id)).toEqual({
      membershipId: w.bob.id,
      joined: true,
      canSendLink: true,
      alsoIn: [],
    });
    expect(byId.get(w.cat.id)).toEqual({
      membershipId: w.cat.id,
      joined: false,
      invite: { expiresAt: new Date(NOW.getTime() + 3 * DAY).toISOString(), expired: false },
      canSendLink: true,
      alsoIn: [],
    });
    expect(byId.get(w.danInDoe.id)).toMatchObject({
      joined: false,
      invite: { expired: true },
      canSendLink: false,
      alsoIn: ['Lee'],
    });
    expect(byId.has(w.lou.id)).toBe(false);
  });

  it('marks an invite past its date as expired', async () => {
    const w = world();
    const caller = await authorizeCaller(w.medplum, 'ann-token');
    const later: Context = { ...w.ctx, now: () => new Date(NOW.getTime() + 4 * DAY) };
    const cat = (await listLogins(later, caller)).find((l) => l.membershipId === w.cat.id);
    expect(cat?.invite?.expired).toBe(true);
  });
});

describe('buildLink', () => {
  const link = (homeOrigin?: string) =>
    buildLink(
      { webOrigin: 'https://boshi.example', homeOrigin },
      'id',
      'secret',
      'a@b.example',
      '',
    );

  it('gives the same link at both addresses', () => {
    const path = '/setpassword/id/secret?email=a%40b.example';
    expect(link('http://192.168.1.20:8105')).toEqual({
      url: `https://boshi.example${path}`,
      homeUrl: `http://192.168.1.20:8105${path}`,
      expiresAt: '',
    });
  });

  it('gives one when there is one address', () => {
    expect(link()).not.toHaveProperty('homeUrl');
    expect(link('https://boshi.example')).not.toHaveProperty('homeUrl');
  });
});
