import { HOUSEHOLD_EXTENSION, sourceUri, usageDataExtension } from '@boshi/fhir-model';
import type { Patient, Project, ProjectMembership } from '@medplum/fhirtypes';
import { AccountsError, type Context } from './accounts.ts';
import { linkPerson, type Self } from './linked.ts';

export interface NewHousehold {
  name: string;
  /** Whether it sends anonymous usage data (ADR-021). */
  usageData: boolean;
}

/** Medplum's limits for a project's name. */
const NAME_LENGTH = { min: 4, max: 72 };

export function parseNewName(body: unknown): string {
  const { name } = (body ?? {}) as Record<string, unknown>;
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed.length < NAME_LENGTH.min || trimmed.length > NAME_LENGTH.max) {
    throw new AccountsError(400, 'bad_request', 'Use 4 to 72 characters for the household name.');
  }
  return trimmed;
}

export function parseNewHousehold(body: unknown): NewHousehold {
  const name = parseNewName(body);
  const { usageData } = body as Record<string, unknown>;
  if (typeof usageData !== 'boolean') {
    throw new AccountsError(400, 'bad_request', 'Say whether to send usage data.');
  }
  return { name, usageData };
}

/**
 * Starts another household on this server for someone who is already in one. They become its
 * owner, admin and first member, with their own name, birth date and sex, linked to themselves in
 * their other households. Nothing else is copied: health records stay where they are.
 *
 * The server's admin rights are needed because Medplum lets nobody else make a project. Everything
 * about the person comes from their own login and record, never from the request.
 */
export async function createHousehold(
  ctx: Context,
  self: Self,
  input: NewHousehold,
): Promise<{ householdId: string; name: string }> {
  const { api } = ctx;
  const me = self.patientId ? await api.read<Patient>('Patient', self.patientId) : undefined;
  if (me?.meta?.project !== self.householdId) {
    throw new AccountsError(
      400,
      'bad_request',
      'Choose which family member you are first, in Settings under Users.',
    );
  }

  const project =
    (await findUnfinished(ctx, self, input.name)) ??
    (await api.createProject(input.name, self.userRef));
  const householdId = project.id;
  if (!householdId) {
    throw new Error('Medplum did not return the new project.');
  }
  await api.patch<Project>('Project', householdId, [
    {
      op: 'add',
      path: '/extension',
      value: [HOUSEHOLD_EXTENSION, usageDataExtension(input.usageData)],
    },
  ]);

  const membership = await ownMembership(ctx, self, householdId);
  const placeholder = membership?.profile.reference;
  if (!membership?.id || !placeholder?.startsWith('Practitioner/')) {
    throw new Error('The new household has no place for its owner.');
  }
  const patient = await api.create<Patient>({
    resourceType: 'Patient',
    meta: { project: householdId, source: sourceUri('manual') },
    active: true,
    ...(me.name ? { name: me.name } : {}),
    ...(me.birthDate ? { birthDate: me.birthDate } : {}),
    ...(me.gender ? { gender: me.gender } : {}),
  });
  await api.patch<ProjectMembership>('ProjectMembership', membership.id, [
    {
      op: 'add',
      path: '/profile',
      value: {
        reference: `Patient/${patient.id ?? ''}`,
        ...(membership.profile.display ? { display: membership.profile.display } : {}),
      },
    },
  ]);
  // The doctor-like profile Medplum makes for a project's owner. Harmless if it stays.
  await api
    .delete('Practitioner', placeholder.slice('Practitioner/'.length))
    .catch(() => undefined);
  await linkPerson(api, self.userRef);
  return { householdId, name: input.name };
}

/** Their membership in one household. */
async function ownMembership(
  { api }: Context,
  self: Self,
  householdId: string,
): Promise<ProjectMembership | undefined> {
  const memberships = await api.search<ProjectMembership>('ProjectMembership', {
    user: self.userRef,
    project: `Project/${householdId}`,
  });
  return memberships.find(
    (m) => m.user.reference === self.userRef && m.project.reference === `Project/${householdId}`,
  );
}

/**
 * A household of this name that an earlier try left without its first member, so that trying
 * again after an error finishes it instead of making a second one.
 */
async function findUnfinished(
  { api }: Context,
  self: Self,
  name: string,
): Promise<Project | undefined> {
  const memberships = await api.search<ProjectMembership>('ProjectMembership', {
    user: self.userRef,
    _count: '100',
  });
  for (const { user, profile, project } of memberships) {
    const id = project.reference?.slice('Project/'.length);
    if (
      user.reference !== self.userRef ||
      !profile.reference?.startsWith('Practitioner/') ||
      !id ||
      id === self.householdId
    ) {
      continue;
    }
    const found = await api.read<Project>('Project', id);
    if (
      found &&
      !found.superAdmin &&
      found.name === name &&
      found.owner?.reference === self.userRef
    ) {
      return found;
    }
  }
  return undefined;
}
