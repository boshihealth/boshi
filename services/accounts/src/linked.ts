import { randomUUID } from 'node:crypto';
import { personIdOf, withPersonId } from '@boshi/fhir-model';
import type { Patient, Project, ProjectMembership } from '@medplum/fhirtypes';
import { AccountsError, type Context } from './accounts.ts';
import { finishHandOver } from './hand-over.ts';
import { MedplumError, type JsonPatchOperation, type MedplumApi } from './medplum.ts';

/**
 * Linked profiles (PRD Data model → Household and people). One login can be a family member in
 * several households, each its own Medplum Project with its own Patient. The login is what links
 * them: every one of those Patients carries the same Boshi person ID, so the person is one person
 * in Boshi. Records stay in the household they were added to; only the person's own details
 * (name, birth date, sex) are kept in step.
 */

/** One of a person's households, from their own point of view. */
export interface LinkedHousehold {
  householdId: string;
  name: string;
  /** Their own family member (Patient) in that household. */
  patientId: string;
  admin: boolean;
}

interface OwnMembership {
  membership: ProjectMembership;
  householdId: string;
  patientId: string;
}

/** The login's active memberships with a Patient profile, one per household, never Super Admin. */
async function patientMemberships(api: MedplumApi, userRef: string): Promise<OwnMembership[]> {
  const memberships = await api.search<ProjectMembership>('ProjectMembership', {
    user: userRef,
    _count: '100',
  });
  const result = new Map<string, OwnMembership>();
  for (const membership of memberships) {
    const householdId = membership.project.reference?.slice('Project/'.length);
    const patientId = membership.profile.reference?.startsWith('Patient/')
      ? membership.profile.reference.slice('Patient/'.length)
      : undefined;
    if (
      membership.active === false ||
      membership.user.reference !== userRef ||
      !householdId ||
      !patientId ||
      result.has(householdId)
    ) {
      continue;
    }
    result.set(householdId, { membership, householdId, patientId });
  }
  return [...result.values()];
}

/**
 * Gives every member record (Patient) of this login the same person ID: the one they already
 * share, or a new one. Safe to run again at any time. Returns the person's households (named, in
 * name order); a household Boshi can't read (e.g. Medplum's own admin project) is left out.
 */
export async function linkPerson(
  api: MedplumApi,
  userRef: string,
  newId: () => string = randomUUID,
  /** Gives them a new ID even if they have one: nobody else's records may share it any more. */
  fresh = false,
): Promise<{ personId: string | undefined; households: LinkedHousehold[] }> {
  const own = await patientMemberships(api, userRef);
  const found = await Promise.all(
    own.map(async (m) => {
      const [patient, project] = await Promise.all([
        api.read<Patient>('Patient', m.patientId),
        api.read<Project>('Project', m.householdId),
      ]);
      return patient && project && !project.superAdmin && patient.meta?.project === m.householdId
        ? { ...m, patient, project }
        : undefined;
    }),
  );
  const linked = found.filter((f) => f !== undefined);
  if (linked.length === 0) {
    return { personId: undefined, households: [] };
  }

  // The ID most of their records already carry wins (ties: the smallest, so it is stable).
  const counts = new Map<string, number>();
  for (const { patient } of linked) {
    const id = personIdOf(patient);
    if (id && !fresh) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const personId =
    [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ??
    newId();

  for (const { patient } of linked) {
    if (personIdOf(patient) !== personId && patient.id) {
      await api.patch('Patient', patient.id, [
        { op: 'add', path: '/identifier', value: withPersonId(patient.identifier, personId) },
      ]);
    }
  }

  return {
    personId,
    households: linked
      .map((l) => ({
        householdId: l.householdId,
        name: l.project.name ?? 'Household',
        patientId: l.patientId,
        admin: l.membership.admin === true,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Someone signed in to a household (admin or not), checked with Medplum. */
export interface Self {
  householdId: string;
  membershipId: string;
  userRef: string;
  /** Their own family member here, if their login is linked to one. */
  patientId: string | undefined;
}

/** Checks a person's own token; unlike admin routes, any family member with a login may call. */
export async function authorizeSelf(api: MedplumApi, accessToken: string): Promise<Self> {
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
  const notAllowed = new AccountsError(403, 'forbidden', 'Only family members can do this.');
  if (!me.userRef.startsWith('User/') || me.superAdminProject) {
    throw notAllowed;
  }
  const membership = await api.read<ProjectMembership>('ProjectMembership', me.membershipId);
  if (
    membership?.project.reference !== `Project/${me.projectId}` ||
    membership.user.reference !== me.userRef ||
    membership.active === false
  ) {
    throw notAllowed;
  }
  const profile = membership.profile.reference ?? '';
  return {
    householdId: me.projectId,
    membershipId: me.membershipId,
    userRef: me.userRef,
    patientId: profile.startsWith('Patient/') ? profile.slice('Patient/'.length) : undefined,
  };
}

/**
 * The person's households, linking their records first. The web app asks this whenever it opens a
 * household, so it is also where a hand-over to them is finished; `tookOver` says that it was.
 */
export async function myHouseholds(
  ctx: Context,
  self: Self,
): Promise<{ households: (LinkedHousehold & { current: boolean })[]; tookOver?: true }> {
  const tookOver = await finishHandOver(ctx, self);
  const { households } = await linkPerson(ctx.api, self.userRef);
  return {
    households: households.map((h) => ({ ...h, current: h.householdId === self.householdId })),
    ...(tookOver ? { tookOver } : {}),
  };
}

/**
 * Whether this person runs the server: the installer's login is also in Medplum's own admin
 * project. Household admins aren't, so this guards what touches every household, like backups.
 */
export async function runsServer(ctx: Context, self: Self): Promise<boolean> {
  const memberships = await ctx.api.search<ProjectMembership>('ProjectMembership', {
    user: self.userRef,
    _count: '100',
  });
  for (const { active, user, project } of memberships) {
    const id = project.reference?.slice('Project/'.length);
    if (active !== false && user.reference === self.userRef && id) {
      if ((await ctx.api.read<Project>('Project', id))?.superAdmin === true) {
        return true;
      }
    }
  }
  return false;
}

/** The details kept the same on every one of a person's member records. */
const SHARED_DETAILS = ['name', 'birthDate', 'gender'] as const;

/**
 * Copies the person's own details (name, birth date, sex) from their member record in this
 * household to their member records in their other households. Only ever their own record: what
 * they can already edit here. Returns the names of the households that changed.
 */
export async function syncMyDetails(ctx: Context, self: Self): Promise<{ updated: string[] }> {
  const { api } = ctx;
  if (!self.patientId) {
    throw new AccountsError(
      400,
      'bad_request',
      'Your login isn’t linked to a family member in this household yet.',
    );
  }
  const source = await api.read<Patient>('Patient', self.patientId);
  if (source?.meta?.project !== self.householdId) {
    throw new AccountsError(404, 'not_found', 'Your family member record wasn’t found.');
  }
  const { households } = await linkPerson(api, self.userRef);
  const updated: string[] = [];
  for (const household of households) {
    if (household.householdId === self.householdId) {
      continue;
    }
    const target = await api.read<Patient>('Patient', household.patientId);
    if (!target?.id) {
      continue;
    }
    const operations = SHARED_DETAILS.flatMap((field): JsonPatchOperation[] => {
      const value = source[field];
      if (JSON.stringify(value) === JSON.stringify(target[field])) {
        return [];
      }
      return value === undefined
        ? [{ op: 'remove', path: `/${field}` }]
        : [{ op: 'add', path: `/${field}`, value }];
    });
    if (operations.length > 0) {
      await api.patch('Patient', target.id, operations);
      updated.push(household.name);
    }
  }
  return { updated };
}

/** For an admin's people list: the other households each login is in, by name. */
export async function otherHouseholdNames(
  api: MedplumApi,
  userRef: string,
  householdId: string,
): Promise<string[]> {
  const own = await patientMemberships(api, userRef);
  const names = await Promise.all(
    own
      .filter((m) => m.householdId !== householdId)
      .map(async (m) => {
        const project = await api.read<Project>('Project', m.householdId);
        return project && !project.superAdmin ? (project.name ?? 'Household') : undefined;
      }),
  );
  return names.filter((n) => n !== undefined).sort((a, b) => a.localeCompare(b));
}
