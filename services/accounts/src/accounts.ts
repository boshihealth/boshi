import { randomBytes } from 'node:crypto';
import type {
  AccessPolicy,
  Login,
  Patient,
  Project,
  ProjectMembership,
  ProjectMembershipAccess,
  ProjectMembershipAccessParameter,
  User,
  UserSecurityRequest,
} from '@medplum/fhirtypes';
import { linkPerson, otherHouseholdNames } from './linked.ts';
import { MedplumError, type MedplumApi } from './medplum.ts';

/** How long links work. Medplum's own invite links also last 7 days. */
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * New-password links last 24 hours: Medplum's default (1 hour) suits a link someone asks for and
 * opens straight away, but an admin's link is sent by text or chat and may wait a few hours.
 */
export const RESET_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** An existing invite link is sent again only if it still has this long to run. */
const REUSE_MIN_REMAINING_MS = 24 * 60 * 60 * 1000;

/** An error with an HTTP status and a message that is safe to show a parent. */
export class AccountsError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const notAllowed = () => new AccountsError(403, 'forbidden', 'Only household admins can do this.');
const notFound = () =>
  new AccountsError(404, 'not_found', 'That person isn’t in this household any more.');
const badRequest = (message: string) => new AccountsError(400, 'bad_request', message);

/** A household admin, checked with Medplum. */
export interface Caller {
  householdId: string;
  membershipId: string;
  userRef: string;
}

export interface PasswordLink {
  url: string;
  /** The same link at the address that works at home without a VPN, if that is another one. */
  homeUrl?: string;
  /** ISO date-time when the link stops working. */
  expiresAt: string;
}

export interface Context {
  api: MedplumApi;
  /** Origin of Boshi's web app, from config. */
  webOrigin: string;
  /** Its address on the home network, if that is another one. */
  homeOrigin?: string | undefined;
  now?: () => Date;
}

/**
 * Checks the caller's own Medplum access token, and that it belongs to a person (not software) who
 * is an admin of the household the token is for, right now. The household always comes from the
 * token, never from the request body.
 */
export async function authorizeCaller(api: MedplumApi, accessToken: string): Promise<Caller> {
  if (!accessToken) {
    throw new AccountsError(401, 'unauthorized', 'Please sign in again.');
  }
  let me;
  try {
    me = await api.me(accessToken);
  } catch (err) {
    if (err instanceof MedplumError && err.status === 401) {
      throw new AccountsError(401, 'unauthorized', 'Please sign in again.');
    }
    throw err;
  }
  if (!me.userRef.startsWith('User/') || me.superAdminProject) {
    throw notAllowed();
  }
  // Read the membership again with full rights: an admin role removed a moment ago counts.
  const membership = await api.read<ProjectMembership>('ProjectMembership', me.membershipId);
  if (
    membership?.project.reference !== `Project/${me.projectId}` ||
    membership.user.reference !== me.userRef ||
    membership.active === false ||
    membership.admin !== true
  ) {
    throw notAllowed();
  }
  return { householdId: me.projectId, membershipId: me.membershipId, userRef: me.userRef };
}

// ---------------------------------------------------------------------------------------------
// Login status for the people list

export interface LoginStatus {
  membershipId: string;
  /** They have chosen a password (or signed in) at least once. */
  joined: boolean;
  /** Their newest invite link, while they haven't joined. */
  invite?: { expiresAt?: string; expired: boolean };
  /**
   * Whether this admin may send a new invite or a new-password link. Not when the login also
   * belongs to a household this admin doesn't manage: a link would let them into it.
   */
  canSendLink: boolean;
  /** The other households this login is in, by name (the same person there: linked profiles). */
  alsoIn: string[];
}

/** Login status for everyone with a login in the caller's household. */
export async function listLogins(ctx: Context, caller: Caller): Promise<LoginStatus[]> {
  const memberships = (
    await ctx.api.search<ProjectMembership>('ProjectMembership', {
      project: `Project/${caller.householdId}`,
      _count: '200',
    })
  ).filter((m) => isPersonMembership(m) && m.active !== false);
  const adminOf = await adminHouseholds(ctx.api, caller.userRef);
  return Promise.all(
    memberships.map(async (membership): Promise<LoginStatus> => {
      const userRef = membership.user.reference ?? '';
      const [state, canSendLink, alsoIn] = await Promise.all([
        loginState(ctx, userRef),
        managesEveryHousehold(ctx.api, userRef, adminOf),
        otherHouseholdNames(ctx.api, userRef, caller.householdId),
      ]);
      return {
        membershipId: membership.id ?? '',
        joined: state.joined,
        ...(state.joined ? {} : { invite: state.invite }),
        canSendLink,
        alsoIn,
      };
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Invites

export interface InviteRequest {
  firstName: string;
  lastName: string;
  email: string;
  /** The family member (Patient) in this household the login is for. */
  patientId: string;
  admin: boolean;
  access: ProjectMembershipAccess[];
}

/**
 * - `link`: a new login, or one that hasn't joined yet: send them this link.
 * - `existing`: they already have a password on this server; they sign in and find this household.
 * - `pending-elsewhere`: invited to another household (that this admin doesn't manage) and not
 *   joined yet; the link they got from there works for this household too.
 */
export type InviteResult =
  | { kind: 'link'; membershipId: string; link: PasswordLink }
  | { kind: 'existing'; membershipId: string }
  | { kind: 'pending-elsewhere'; membershipId: string };

/** Checks and tidies an invite from the web app. */
export function parseInviteRequest(body: unknown): InviteRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const text = (name: string, label: string, max = 100): string => {
    const value = b[name];
    if (typeof value !== 'string' || !value.trim()) {
      throw badRequest(`Add their ${label}.`);
    }
    if (value.trim().length > max) {
      throw badRequest(`Their ${label} is too long.`);
    }
    return value.trim();
  };
  const firstName = text('firstName', 'first name');
  const lastName = text('lastName', 'last name');
  const email = text('email', 'email address', 72).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw badRequest('Check the email address.');
  }
  const patientId = b.patientId;
  if (typeof patientId !== 'string' || !/^[A-Za-z0-9\-.]{1,64}$/.test(patientId)) {
    throw badRequest('Choose who they are in the family.');
  }
  if (b.admin !== undefined && typeof b.admin !== 'boolean') {
    throw badRequest('“admin” must be true or false.');
  }
  return {
    firstName,
    lastName,
    email,
    patientId,
    admin: b.admin === true,
    access: parseAccess(b.access),
  };
}

function parseAccess(value: unknown): ProjectMembershipAccess[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > 50) {
    throw badRequest('Sharing settings are not valid.');
  }
  return value.map((entry): ProjectMembershipAccess => {
    const e = (entry ?? {}) as {
      policy?: { reference?: unknown };
      parameter?: unknown;
    };
    const reference = e.policy?.reference;
    if (typeof reference !== 'string' || !/^AccessPolicy\/[A-Za-z0-9\-.]{1,64}$/.test(reference)) {
      throw badRequest('Sharing settings are not valid.');
    }
    const parameters = e.parameter ?? [];
    if (!Array.isArray(parameters) || parameters.length > 10) {
      throw badRequest('Sharing settings are not valid.');
    }
    return {
      policy: { reference },
      ...(parameters.length > 0 ? { parameter: parameters.map(parseParameter) } : {}),
    };
  });
}

function parseParameter(value: unknown): ProjectMembershipAccessParameter {
  const p = (value ?? {}) as {
    name?: unknown;
    valueString?: unknown;
    valueReference?: { reference?: unknown };
  };
  if (typeof p.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.name)) {
    throw badRequest('Sharing settings are not valid.');
  }
  if (typeof p.valueReference?.reference === 'string') {
    return { name: p.name, valueReference: { reference: p.valueReference.reference } };
  }
  if (typeof p.valueString === 'string') {
    return { name: p.name, valueString: p.valueString };
  }
  throw badRequest('Sharing settings are not valid.');
}

/**
 * Invites someone to the caller's household as a server-level login (so one person can be in
 * several households), with one of the household's family members as their profile. Medplum makes
 * a 7-day invite request for a new login; this returns a link to it.
 */
export async function createInvite(
  ctx: Context,
  caller: Caller,
  input: InviteRequest,
): Promise<InviteResult> {
  const { api } = ctx;
  const household = `Project/${caller.householdId}`;

  const patient = await api.read<Patient>('Patient', input.patientId);
  if (patient?.meta?.project !== caller.householdId) {
    throw badRequest('That family member isn’t in this household.');
  }
  const taken = await api.search<ProjectMembership>('ProjectMembership', {
    project: household,
    profile: `Patient/${input.patientId}`,
  });
  if (taken.some((m) => m.active !== false)) {
    throw new AccountsError(409, 'conflict', 'This family member already has a login.');
  }
  await checkPolicies(api, caller, input.access);
  return sendInvite(ctx, caller.householdId, await adminHouseholds(api, caller.userRef), input);
}

/**
 * The invite itself, for a member and household already checked. `adminOf`: the households (as
 * "Project/…") the inviter answers for; a link is only made for a login that is in no others.
 */
export async function sendInvite(
  ctx: Context,
  householdId: string,
  adminOf: ReadonlySet<string>,
  input: InviteRequest,
  /** False while the member is still someone else's own record too (see hand-over.ts). */
  linkRecords = true,
): Promise<InviteResult> {
  const { api } = ctx;
  let membership: ProjectMembership;
  try {
    membership = await api.invite(householdId, {
      resourceType: 'Patient',
      scope: 'server',
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      sendEmail: false,
      membership: {
        profile: { reference: `Patient/${input.patientId}` },
        admin: input.admin,
        ...(input.access.length > 0 ? { access: input.access } : {}),
      },
    });
  } catch (err) {
    if (err instanceof MedplumError && /already a member/i.test(err.message)) {
      throw new AccountsError(
        409,
        'conflict',
        'Someone with this email can already sign in to this household.',
      );
    }
    if (err instanceof MedplumError && err.status === 400) {
      throw badRequest(`The invite did not go through: ${err.message}`);
    }
    throw err;
  }

  const membershipId = membership.id ?? '';
  const userRef = membership.user.reference ?? '';
  // Someone already in another household is the same person here. Best effort: if it fails,
  // their next visit links them (see myHouseholds).
  if (linkRecords) {
    await linkPerson(api, userRef).catch(() => undefined);
  }
  const state = await loginState(ctx, userRef);
  if (state.joined) {
    return { kind: 'existing', membershipId };
  }
  if (!(await managesEveryHousehold(api, userRef, adminOf))) {
    return { kind: 'pending-elsewhere', membershipId };
  }
  const now = nowOf(ctx);
  const usable = state.newest;
  if (
    usable &&
    usableUntil(usable, now) !== undefined &&
    new Date(usable.expiresAt ?? 0).getTime() - now.getTime() >= REUSE_MIN_REMAINING_MS &&
    usable.id
  ) {
    return {
      kind: 'link',
      membershipId,
      link: buildLink(ctx, usable.id, usable.secret, input.email, usable.expiresAt ?? ''),
    };
  }
  return { kind: 'link', membershipId, link: await newPasswordLink(ctx, userRef, 'invite') };
}

/** A new invite link for someone who hasn't joined yet; any earlier links stop working. */
export async function resendInvite(
  ctx: Context,
  caller: Caller,
  membershipId: string,
): Promise<PasswordLink> {
  const { userRef } = await loadTarget(ctx.api, caller, membershipId);
  const state = await loginState(ctx, userRef);
  if (state.joined) {
    throw new AccountsError(
      409,
      'already_joined',
      'They’ve already chosen a password. Use “Reset password” if they forgot it.',
    );
  }
  await assertManagesEveryHousehold(ctx.api, caller, userRef);
  return newPasswordLink(ctx, userRef, 'invite');
}

/**
 * A one-time link for choosing a new password, for 24 hours; any earlier links stop working. Their
 * current password keeps working until the link is used, then Medplum signs them out everywhere.
 */
export async function resetPassword(
  ctx: Context,
  caller: Caller,
  membershipId: string,
): Promise<PasswordLink> {
  const { userRef } = await loadTarget(ctx.api, caller, membershipId);
  await assertManagesEveryHousehold(ctx.api, caller, userRef);
  return newPasswordLink(ctx, userRef, 'reset');
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** A membership in the caller's household that belongs to a person's login. */
export async function loadTarget(
  api: MedplumApi,
  caller: Caller,
  membershipId: string,
): Promise<{ membership: ProjectMembership; userRef: string }> {
  if (!/^[A-Za-z0-9\-.]{1,64}$/.test(membershipId)) {
    throw notFound();
  }
  const membership = await api.read<ProjectMembership>('ProjectMembership', membershipId);
  // Someone else's household looks the same as no one at all.
  if (
    membership?.project.reference !== `Project/${caller.householdId}` ||
    membership.active === false
  ) {
    throw notFound();
  }
  if (!isPersonMembership(membership)) {
    throw badRequest('This entry has no login.');
  }
  return { membership, userRef: membership.user.reference ?? '' };
}

export function isPersonMembership(m: ProjectMembership): boolean {
  return (
    !!m.user.reference?.startsWith('User/') &&
    ['Patient/', 'Practitioner/', 'RelatedPerson/'].some((t) => m.profile.reference?.startsWith(t))
  );
}

/** The household's own access policy for admins, which every admin made by Boshi has. */
export function adminAccess(project: Project | undefined): ProjectMembershipAccess[] {
  const policy = project?.defaultAccessPolicies?.find(
    (p) => p.profileType === 'Admin',
  )?.accessPolicy;
  return policy ? [{ policy }] : [];
}

/** The households (as "Project/…") a login is an active admin of. */
export async function adminHouseholds(api: MedplumApi, userRef: string): Promise<Set<string>> {
  const mine = await api.search<ProjectMembership>('ProjectMembership', {
    user: userRef,
    _count: '100',
  });
  return new Set(
    mine
      .filter((m) => m.admin === true && m.active !== false && m.user.reference === userRef)
      .map((m) => m.project.reference ?? ''),
  );
}

/** Whether every household the login belongs to is one the caller is an admin of. */
export async function managesEveryHousehold(
  api: MedplumApi,
  userRef: string,
  adminOf: ReadonlySet<string>,
): Promise<boolean> {
  const theirs = await api.search<ProjectMembership>('ProjectMembership', {
    user: userRef,
    _count: '100',
  });
  return theirs
    .filter((m) => m.active !== false)
    .every((m) => adminOf.has(m.project.reference ?? ''));
}

export async function assertManagesEveryHousehold(
  api: MedplumApi,
  caller: Caller,
  userRef: string,
): Promise<void> {
  if (!(await managesEveryHousehold(api, userRef, await adminHouseholds(api, caller.userRef)))) {
    throw new AccountsError(
      403,
      'other_household',
      'This login is also used in a household you don’t manage, so it can’t be changed here. Ask an admin of that household.',
    );
  }
}

/** Sharing must use this household's own access policies. */
async function checkPolicies(
  api: MedplumApi,
  caller: Caller,
  access: readonly ProjectMembershipAccess[],
): Promise<void> {
  const ids = [...new Set(access.map((a) => a.policy.reference?.slice('AccessPolicy/'.length)))];
  for (const id of ids) {
    const policy = id ? await api.read<AccessPolicy>('AccessPolicy', id) : undefined;
    if (policy?.meta?.project !== caller.householdId) {
      throw badRequest('Sharing settings are not valid.');
    }
  }
}

interface LoginState {
  joined: boolean;
  /** Newest password link (invite or reset), used or not. */
  newest?: UserSecurityRequest;
  invite: { expiresAt?: string; expired: boolean };
}

/**
 * Whether the login has joined: Medplum marks the email verified when a password is set with a
 * link; logins from before (set with Boshi's old one-time code) count once they've signed in.
 */
export async function loginState(ctx: Context, userRef: string): Promise<LoginState> {
  const { api } = ctx;
  const now = nowOf(ctx);
  const [user, requests] = await Promise.all([
    api.read<User>('User', userRef.slice('User/'.length)),
    api.search<UserSecurityRequest>('UserSecurityRequest', {
      user: userRef,
      _sort: '-_lastUpdated',
      _count: '50',
    }),
  ]);
  const newest = requests
    .filter((r) => r.type !== 'verify-email')
    .sort((a, b) => (b.meta?.lastUpdated ?? '').localeCompare(a.meta?.lastUpdated ?? ''))[0];
  const joined = user?.emailVerified === true || (await hasSignedIn(api, userRef));
  const until = newest ? usableUntil(newest, now) : undefined;
  return {
    joined,
    ...(newest ? { newest } : {}),
    invite: {
      ...(newest?.expiresAt ? { expiresAt: newest.expiresAt } : {}),
      expired: until === undefined,
    },
  };
}

async function hasSignedIn(api: MedplumApi, userRef: string): Promise<boolean> {
  const logins = await api.search<Login>('Login', {
    user: userRef,
    _sort: '-_lastUpdated',
    _count: '20',
  });
  return logins.some((l) => l.granted === true && l.authMethod !== 'client');
}

/**
 * Ends the sessions of an access that is gone. Medplum refuses them anyway, but with an answer that
 * leaves an open Boshi showing errors; this one takes it back to the sign-in page.
 */
export async function endSessions(
  api: MedplumApi,
  userRef: string,
  of: (login: Login) => boolean,
): Promise<void> {
  const logins = await api.search<Login>('Login', {
    user: userRef,
    _sort: '-_lastUpdated',
    _count: '1000',
  });
  for (const login of logins) {
    if (login.id && !login.revoked && of(login)) {
      await api.patch('Login', login.id, [{ op: 'add', path: '/revoked', value: true }]);
    }
  }
}

/** When the request stops working, or undefined if it already has (used or expired). */
function usableUntil(request: UserSecurityRequest, now: Date): string | undefined {
  if (request.used || !request.expiresAt) {
    return undefined;
  }
  return new Date(request.expiresAt).getTime() > now.getTime() ? request.expiresAt : undefined;
}

/**
 * Makes a new one-time password link the way Medplum's own reset does: earlier unused password
 * links are marked used first, so only the newest works. Medplum's `/auth/setpassword` checks the
 * secret, `used`, the type (not `verify-email`) and `expiresAt`.
 */
export async function newPasswordLink(
  ctx: Context,
  userRef: string,
  type: 'invite' | 'reset',
): Promise<PasswordLink> {
  const { api } = ctx;
  const user = await api.read<User>('User', userRef.slice('User/'.length));
  if (!user?.email) {
    throw badRequest('This login has no email address.');
  }
  await retirePasswordLinks(api, userRef);
  const now = nowOf(ctx);
  const expiresAt = new Date(
    now.getTime() + (type === 'invite' ? INVITE_LIFETIME_MS : RESET_LIFETIME_MS),
  ).toISOString();
  const request = await api.create<UserSecurityRequest>({
    resourceType: 'UserSecurityRequest',
    type,
    user: { reference: userRef },
    // Medplum's own secrets are 16 random bytes; these are 32.
    secret: randomBytes(32).toString('hex'),
    expiresAt,
  });
  if (!request.id) {
    throw new MedplumError(502, 'Medplum did not save the link.');
  }
  return buildLink(ctx, request.id, request.secret, user.email, expiresAt);
}

async function retirePasswordLinks(api: MedplumApi, userRef: string): Promise<void> {
  const requests = await api.search<UserSecurityRequest>('UserSecurityRequest', {
    user: userRef,
    _count: '100',
  });
  for (const r of requests) {
    if (!r.used && r.type !== 'verify-email' && r.id) {
      await api.patch('UserSecurityRequest', r.id, [{ op: 'add', path: '/used', value: true }]);
    }
  }
}

/** Boshi's set-password page, with Medplum's request ID and secret, and the email to sign in with. */
export function buildLink(
  { webOrigin, homeOrigin }: Pick<Context, 'webOrigin' | 'homeOrigin'>,
  id: string,
  secret: string,
  email: string,
  expiresAt: string,
): PasswordLink {
  const at = (origin: string) => {
    const url = new URL(
      `/setpassword/${encodeURIComponent(id)}/${encodeURIComponent(secret)}`,
      origin,
    );
    url.searchParams.set('email', email);
    return url.toString();
  };
  return {
    url: at(webOrigin),
    ...(homeOrigin && homeOrigin !== webOrigin ? { homeUrl: at(homeOrigin) } : {}),
    expiresAt,
  };
}

function nowOf(ctx: Context): Date {
  return ctx.now?.() ?? new Date();
}
