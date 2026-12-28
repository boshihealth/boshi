import { HAND_OVER_EXTENSION_URL } from '@boshi/fhir-model';
import type { Extension, Patient, Project, ProjectMembership, User } from '@medplum/fhirtypes';
import {
  AccountsError,
  adminAccess,
  adminHouseholds,
  endSessions,
  isPersonMembership,
  loginState,
  resendInvite,
  sendInvite,
  type Caller,
  type Context,
  type InviteResult,
} from './accounts.ts';
import { linkPerson, type Self } from './linked.ts';
import { parseEmail } from './login-email.ts';
import { MedplumError, type MedplumApi } from './medplum.ts';

/**
 * Handing a household to someone else. The person who set it up chooses a family member, who gets
 * their own login. Nothing else changes until that person opens the household: then they become its
 * owner and admin, and the one who handed it over loses access. So a link that is never used, or
 * went to a mistyped address, locks nobody out.
 *
 * The family member may be the one the owner has been signing in as (a made-up household for trying
 * Boshi). That record then stops being the owner's own, so nothing about them reaches it any more.
 */

const badRequest = (message: string) => new AccountsError(400, 'bad_request', message);

/** Memberships, by ID. */
interface HandOver {
  /** The owner's, which ends. */
  from: string;
  /** The new owner's. */
  to: string;
  /** `to` was made for this, so cancelling takes it away again. */
  made: boolean;
}

/** For the household's admins, in Settings. */
export interface HandOverStatus {
  /** Whether the caller set up this household: only they can hand it over. */
  allowed: boolean;
  pending?: { membershipId: string; name: string; email?: string; joined: boolean };
}

export interface HandOverRequest {
  patientId: string;
  /** Needed if the family member has no login yet. */
  email?: string;
}

export function parseHandOver(body: unknown): HandOverRequest {
  const { patientId, email } = (body ?? {}) as Record<string, unknown>;
  if (typeof patientId !== 'string' || !/^[A-Za-z0-9\-.]{1,64}$/.test(patientId)) {
    throw badRequest('Choose a family member.');
  }
  return { patientId, ...(email === undefined ? {} : { email: parseEmail(body) }) };
}

export async function handOverStatus(ctx: Context, caller: Caller): Promise<HandOverStatus> {
  const { api } = ctx;
  const { ownerRef, handOver } = await load(api, caller.householdId);
  const allowed = ownerRef === caller.userRef;
  const to = handOver && (await api.read<ProjectMembership>('ProjectMembership', handOver.to));
  if (!allowed || !to?.id) {
    return { allowed };
  }
  const userRef = to.user.reference ?? '';
  const [patient, user, { joined }] = await Promise.all([
    readProfile(api, to),
    api.read<User>('User', userRef.slice('User/'.length)),
    loginState(ctx, userRef),
  ]);
  const { firstName, lastName } = nameOf(patient);
  return {
    allowed,
    pending: {
      membershipId: to.id,
      name: `${firstName} ${lastName}`.trim(),
      ...(user?.email ? { email: user.email } : {}),
      joined,
    },
  };
}

export async function startHandOver(
  ctx: Context,
  caller: Caller,
  input: HandOverRequest,
): Promise<InviteResult> {
  const { api } = ctx;
  const { project, handOver } = await loadOwned(api, caller);
  if (handOver) {
    throw new AccountsError(409, 'conflict', 'This household is already being handed over.');
  }
  const patient = await api.read<Patient>('Patient', input.patientId);
  if (patient?.meta?.project !== caller.householdId) {
    throw badRequest('That family member isn’t in this household.');
  }
  const profile = `Patient/${input.patientId}`;
  const theirs = (
    await api.search<ProjectMembership>('ProjectMembership', {
      project: `Project/${caller.householdId}`,
      profile,
    })
  ).find(
    (m) =>
      m.active !== false &&
      m.profile.reference === profile &&
      isPersonMembership(m) &&
      m.user.reference !== caller.userRef,
  );

  let result: InviteResult;
  if (theirs?.id) {
    result = await existingLogin(ctx, caller, theirs.id, theirs.user.reference ?? '');
  } else {
    if (!input.email) {
      throw badRequest('Add their email address.');
    }
    const { firstName, lastName } = nameOf(patient);
    result = await sendInvite(
      ctx,
      caller.householdId,
      await adminHouseholds(api, caller.userRef),
      {
        // Medplum needs both.
        firstName: firstName || lastName || 'Boshi',
        lastName: lastName || firstName || 'Boshi',
        email: input.email,
        patientId: input.patientId,
        admin: true,
        access: adminAccess(project),
      },
      false,
    );
  }
  await save(api, caller.userRef, caller.householdId, {
    from: caller.membershipId,
    to: result.membershipId,
    made: !theirs,
  });
  return result;
}

/** The family member can already sign in, or was invited before. */
async function existingLogin(
  ctx: Context,
  caller: Caller,
  membershipId: string,
  userRef: string,
): Promise<InviteResult> {
  if ((await loginState(ctx, userRef)).joined) {
    return { kind: 'existing', membershipId };
  }
  try {
    return { kind: 'link', membershipId, link: await resendInvite(ctx, caller, membershipId) };
  } catch (err) {
    if (err instanceof AccountsError && err.code === 'other_household') {
      return { kind: 'pending-elsewhere', membershipId };
    }
    throw err;
  }
}

export async function cancelHandOver(ctx: Context, caller: Caller): Promise<void> {
  const { api } = ctx;
  const { handOver } = await loadOwned(api, caller);
  if (!handOver) {
    // Finished or cancelled a moment ago, or their access was removed under Users.
    return;
  }
  // First, so that it can't finish any more.
  await save(api, caller.userRef, caller.householdId, undefined);
  if (handOver.made) {
    await removeMembership(api, handOver.to);
  }
}

/**
 * Finishes a hand-over to the person now opening the household. True if there was one. Each step
 * can be repeated: the hand-over is found through the household's owner, which changes last.
 */
export async function finishHandOver(ctx: Context, self: Self): Promise<boolean> {
  const { api } = ctx;
  const { project, ownerRef, handOver } = await load(api, self.householdId);
  if (!project || !ownerRef || handOver?.to !== self.membershipId) {
    return false;
  }
  const mine = await api.read<ProjectMembership>('ProjectMembership', self.membershipId);
  if (!mine) {
    return false;
  }
  if (mine.admin !== true) {
    await api.patch('ProjectMembership', self.membershipId, [
      { op: 'add', path: '/admin', value: true },
      { op: 'add', path: '/access', value: adminAccess(project) },
      // Policies only ever add access, but the household's admins have just this one.
      ...(mine.accessPolicy ? [{ op: 'remove' as const, path: '/accessPolicy' }] : []),
    ]);
  }
  const from = await api.read<ProjectMembership>('ProjectMembership', handOver.from);
  await removeMembership(api, handOver.from);
  await endSessions(
    api,
    ownerRef,
    (l) => l.membership?.reference === `ProjectMembership/${handOver.from}`,
  );
  // Gone already on a second try, so whether it was the same family member isn't known then.
  if (!from || from.profile.reference === mine.profile.reference) {
    await linkPerson(api, self.userRef, undefined, true);
  }
  await api.patch<Project>('Project', self.householdId, [
    { op: 'add', path: '/owner', value: mine.user },
  ]);
  // Harmless if it stays: it only counts for a household's owner.
  await save(api, ownerRef, self.householdId, undefined).catch(() => undefined);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Helpers

async function removeMembership(api: MedplumApi, id: string): Promise<void> {
  await api.delete('ProjectMembership', id).catch((err: unknown) => {
    // Two devices can finish it at once.
    if (!(err instanceof MedplumError && (err.status === 404 || err.status === 410))) {
      throw err;
    }
  });
}

async function readProfile(
  api: MedplumApi,
  membership: ProjectMembership,
): Promise<Patient | undefined> {
  const reference = membership.profile.reference ?? '';
  return reference.startsWith('Patient/')
    ? api.read<Patient>('Patient', reference.slice('Patient/'.length))
    : undefined;
}

function nameOf(patient: Patient | undefined): { firstName: string; lastName: string } {
  const name = patient?.name?.[0];
  return { firstName: name?.given?.[0] ?? '', lastName: name?.family ?? '' };
}

/** The household, its owner, and the hand-over they started, if the new owner still has access. */
async function load(
  api: MedplumApi,
  householdId: string,
): Promise<{ project?: Project; ownerRef?: string; handOver?: HandOver }> {
  const project = await api.read<Project>('Project', householdId);
  const ownerRef = project?.owner?.reference;
  if (!project || !ownerRef?.startsWith('User/')) {
    return project ? { project } : {};
  }
  const owner = await api.read<User>('User', ownerRef.slice('User/'.length));
  const handOver = parse(owner?.extension?.find((e) => isFor(e, householdId)));
  const to = handOver && (await api.read<ProjectMembership>('ProjectMembership', handOver.to));
  const valid = to?.active !== false && to?.project.reference === `Project/${householdId}`;
  return { project, ownerRef, ...(handOver && valid ? { handOver } : {}) };
}

async function loadOwned(api: MedplumApi, caller: Caller) {
  const loaded = await load(api, caller.householdId);
  if (loaded.ownerRef !== caller.userRef) {
    throw new AccountsError(
      403,
      'forbidden',
      'Only the person who set up this household can hand it over.',
    );
  }
  return loaded;
}

const part = (extension: Extension | undefined, url: string) =>
  extension?.extension?.find((e) => e.url === url);

const isFor = (extension: Extension, householdId: string) =>
  extension.url === HAND_OVER_EXTENSION_URL &&
  part(extension, 'household')?.valueString === householdId;

function parse(extension: Extension | undefined): HandOver | undefined {
  const from = part(extension, 'from')?.valueString;
  const to = part(extension, 'to')?.valueString;
  return from && to
    ? { from, to, made: part(extension, 'made')?.valueBoolean === true }
    : undefined;
}

/** Writes, or with `undefined` removes, the owner's note about this household. */
async function save(
  api: MedplumApi,
  ownerRef: string,
  householdId: string,
  handOver: HandOver | undefined,
): Promise<void> {
  const id = ownerRef.slice('User/'.length);
  const user = await api.read<User>('User', id);
  if (!user) {
    return;
  }
  const extension: Extension[] = (user.extension ?? []).filter((e) => !isFor(e, householdId));
  if (handOver) {
    extension.push({
      url: HAND_OVER_EXTENSION_URL,
      extension: [
        { url: 'household', valueString: householdId },
        { url: 'from', valueString: handOver.from },
        { url: 'to', valueString: handOver.to },
        { url: 'made', valueBoolean: handOver.made },
      ],
    });
  }
  if (extension.length > 0) {
    await api.patch<User>('User', id, [{ op: 'add', path: '/extension', value: extension }]);
  } else if (user.extension) {
    await api.patch<User>('User', id, [{ op: 'remove', path: '/extension' }]);
  }
}
