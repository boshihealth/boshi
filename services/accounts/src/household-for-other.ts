import { HOUSEHOLD_EXTENSION, sourceUri, usageDataExtension } from '@boshi/fhir-model';
import type { Patient, Project, ProjectMembership, User } from '@medplum/fhirtypes';
import {
  AccountsError,
  adminAccess,
  adminHouseholds,
  loginState,
  managesEveryHousehold,
  newPasswordLink,
  sendInvite,
  type Context,
  type InviteResult,
} from './accounts.ts';
import { runsServer, type Self } from './linked.ts';
import { parseEmail } from './login-email.ts';
import { parseNewName } from './new-household.ts';

export interface HouseholdForOther {
  name: string;
  firstName: string;
  lastName: string;
  email: string;
}

const badRequest = (message: string) => new AccountsError(400, 'bad_request', message);

export function parseHouseholdForOther(body: unknown): HouseholdForOther {
  const name = parseNewName(body);
  const given = body as Record<string, unknown>;
  const text = (field: string, label: string) => {
    const value = given[field];
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed || trimmed.length > 100) {
      throw badRequest(`Add their ${label}.`);
    }
    return trimmed;
  };
  return {
    name,
    firstName: text('firstName', 'first name'),
    lastName: text('lastName', 'last name'),
    email: parseEmail(body),
  };
}

/**
 * Starts a household for someone else on this server. They are its owner, admin and only member; the
 * one who made it never has access. For whoever runs the server only: it is their computer. Usage
 * data starts off, as nobody has asked the new admin yet.
 *
 * Nobody in that household could send its link again, so asking with the same household name and
 * email makes a new link for it, for as long as they haven't joined.
 */
export async function createHouseholdFor(
  ctx: Context,
  self: Self,
  input: HouseholdForOther,
): Promise<InviteResult> {
  const { api } = ctx;
  if (!(await runsServer(ctx, self))) {
    throw new AccountsError(
      403,
      'forbidden',
      'Only the person who set up this server can add a household for someone else.',
    );
  }
  // Logins that belong to the server, not to one household: the kind invites use.
  const theirs = (await api.search<User>('User', { 'email:exact': input.email })).find(
    (u) => !u.project,
  );
  const userRef = theirs?.id ? `User/${theirs.id}` : undefined;
  if (userRef === self.userRef) {
    throw badRequest('That’s your own email address. Choose “For me” instead.');
  }
  const adminOf = await adminHouseholds(api, self.userRef);
  const waiting = userRef && (await findWaiting(ctx, userRef, input.name));
  if (waiting) {
    adminOf.add(waiting.project.reference ?? '');
    const membershipId = waiting.id ?? '';
    return (await managesEveryHousehold(api, userRef, adminOf))
      ? { kind: 'link', membershipId, link: await newPasswordLink(ctx, userRef, 'invite') }
      : { kind: 'pending-elsewhere', membershipId };
  }

  const project = await api.createProject(input.name);
  const householdId = project.id;
  if (!householdId) {
    throw new Error('Medplum did not return the new project.');
  }
  adminOf.add(`Project/${householdId}`);
  try {
    return await fill(ctx, project, householdId, adminOf, input);
  } catch (err) {
    // Nobody could ever open what is there so far.
    await api.expunge('Project', householdId).catch(() => undefined);
    throw err;
  }
}

/** Its choices, its first member with their login, and its owner. */
async function fill(
  ctx: Context,
  project: Project,
  householdId: string,
  adminOf: ReadonlySet<string>,
  { firstName, lastName, email }: HouseholdForOther,
): Promise<InviteResult> {
  const { api } = ctx;
  await api.patch<Project>('Project', householdId, [
    { op: 'add', path: '/extension', value: [HOUSEHOLD_EXTENSION, usageDataExtension(false)] },
  ]);
  const patient = await api.create<Patient>({
    resourceType: 'Patient',
    meta: { project: householdId, source: sourceUri('manual') },
    active: true,
    name: [{ given: [firstName], family: lastName }],
  });
  const result = await sendInvite(ctx, householdId, adminOf, {
    firstName,
    lastName,
    email,
    patientId: patient.id ?? '',
    admin: true,
    access: adminAccess(project),
  });
  const membership = await api.read<ProjectMembership>('ProjectMembership', result.membershipId);
  if (!membership) {
    throw new Error('The new household has no place for its owner.');
  }
  await api.patch<Project>('Project', householdId, [
    { op: 'add', path: '/owner', value: membership.user },
  ]);
  return result;
}

/** Their place in a household of this name that was made for them, if they haven't joined yet. */
async function findWaiting(
  ctx: Context,
  userRef: string,
  name: string,
): Promise<ProjectMembership | undefined> {
  const { api } = ctx;
  if ((await loginState(ctx, userRef)).joined) {
    return undefined;
  }
  const memberships = await api.search<ProjectMembership>('ProjectMembership', {
    user: userRef,
    _count: '100',
  });
  for (const membership of memberships) {
    const id = membership.project.reference?.slice('Project/'.length);
    const project = id ? await api.read<Project>('Project', id) : undefined;
    if (project?.name === name && project.owner?.reference === userRef) {
      return membership;
    }
  }
  return undefined;
}
