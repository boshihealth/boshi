import { getDisplayString, normalizeErrorString, type MedplumClient } from '@medplum/core';
import type {
  Patient,
  Project,
  ProjectMembership,
  User,
  UserSecurityRequest,
} from '@medplum/fhirtypes';
import { buildMemberPatient, memberDisplayName } from '../household.ts';
import { HOUSEHOLD_PARAM } from './household-memory.ts';
import {
  applySharing,
  buildMembershipAccess,
  loadSharingPolicies,
  readSharing,
  type Sharing,
  type SharingPolicies,
} from './sharing.ts';

/** Someone who can sign in to the household. */
export interface Person {
  membership: ProjectMembership;
  name: string;
  email?: string;
  admin: boolean;
  /** Invited, but has not chosen a password yet. */
  pending: boolean;
  isYou: boolean;
  /** The installer, who owns the household; Medplum never lets them be removed. */
  isOwner: boolean;
  /** Their login belongs to this household, so an admin can make them a password link. */
  householdLogin: boolean;
  /** The family member this login belongs to, if any. */
  patientId?: string;
  /** What they can see; undefined if set up outside Boshi. */
  sharing?: Sharing;
}

const PROFILE_TYPES = ['Patient/', 'Practitioner/', 'RelatedPerson/'];

/** Turns memberships into the people list. Bots and apps (which also have memberships) are left out. */
export function buildPeople(input: {
  memberships: readonly ProjectMembership[];
  users: readonly User[];
  patients: readonly Patient[];
  project: Project;
  myMembershipId?: string;
  /** The signed-in person's name, used when their membership has none. */
  myName?: string;
  policies?: SharingPolicies;
}): Person[] {
  const users = new Map(input.users.map((u) => [`User/${u.id ?? ''}`, u]));
  const patients = new Map(input.patients.map((p) => [`Patient/${p.id ?? ''}`, p]));
  return input.memberships
    .filter((m) => PROFILE_TYPES.some((t) => m.profile.reference?.startsWith(t)))
    .map((membership): Person => {
      const userRef = membership.user.reference ?? '';
      const user = users.get(userRef);
      const profileRef = membership.profile.reference ?? '';
      const patient = patients.get(profileRef);
      const email = user?.email ?? membership.user.display;
      const isYou = !!input.myMembershipId && membership.id === input.myMembershipId;
      return {
        membership,
        name: patient
          ? memberDisplayName(patient)
          : ((isYou ? input.myName : undefined) ??
            membership.profile.display ??
            email ??
            'Unnamed person'),
        ...(email ? { email } : {}),
        admin: !!membership.admin,
        pending: !!user && user.emailVerified !== true,
        isYou,
        isOwner: !!userRef && input.project.owner?.reference === userRef,
        householdLogin: !!user,
        ...(profileRef.startsWith('Patient/')
          ? { patientId: profileRef.slice('Patient/'.length) }
          : {}),
        ...(input.policies ? { sharing: readSharing(membership, input.policies) } : {}),
      };
    })
    .sort(
      (a, b) =>
        Number(b.isYou) - Number(a.isYou) ||
        Number(b.admin) - Number(a.admin) ||
        a.name.localeCompare(b.name),
    );
}

/** "Jane" for "Jane Doe". */
export function firstNameOf(person: Person): string {
  return person.name.split(' ')[0] ?? person.name;
}

/** "Sees everyone", "Sees Mei and Sam Doe", or "Custom access". A person always sees themself. */
export function describeSharing(person: Person, patients: readonly Patient[]): string {
  if (!person.sharing) {
    return 'Custom access (set outside Boshi)';
  }
  if (person.sharing.kind === 'everyone') {
    return 'Sees everyone';
  }
  const ids = new Set([
    ...person.sharing.patientIds,
    ...(person.patientId ? [person.patientId] : []),
  ]);
  const names = patients.filter((p) => ids.has(p.id ?? '')).map((p) => memberDisplayName(p));
  if (names.length === 0) {
    return 'Sees no one';
  }
  const last = names.pop() ?? '';
  return `Sees ${names.length > 0 ? `${names.join(', ')} and ${last}` : last}`;
}

/** Why this person's access can't be removed, or undefined if it can. */
export function whyCannotRemove(person: Person, people: readonly Person[]): string | undefined {
  if (person.isYou) {
    return "You can't remove yourself.";
  }
  if (person.isOwner) {
    return 'The person who set up this household always has access.';
  }
  if (person.admin && people.filter((p) => p.admin).length <= 1) {
    return 'The household needs at least one admin.';
  }
  return undefined;
}

/** Why this person's admin role can't be changed, or undefined if it can. */
export function whyCannotChangeAdmin(
  person: Person,
  people: readonly Person[],
): string | undefined {
  if (person.isYou) {
    return 'Ask another admin to change your role.';
  }
  if (person.isOwner) {
    return 'The person who set up this household is always an admin.';
  }
  if (person.admin && people.filter((p) => p.admin).length <= 1) {
    return 'The household needs at least one admin.';
  }
  return undefined;
}

export interface PeopleData {
  people: Person[];
  /** Everyone in the family, sorted by name. */
  patients: Patient[];
  policies: SharingPolicies;
}

/** Loads everyone who can sign in. Needs a household admin. */
export async function loadPeople(medplum: MedplumClient): Promise<PeopleData> {
  const projectId = requireProjectId(medplum);
  const options = { cache: 'no-cache' } as const;
  const [memberships, users, patients, project, policies] = await Promise.all([
    medplum.searchResources('ProjectMembership', { _count: '200' }, options),
    // Only logins that belong to this household are readable; others show their membership's details.
    medplum.searchResources('User', { _count: '200' }, options),
    medplum.searchResources('Patient', { _count: '200' }, options),
    medplum.readResource('Project', projectId),
    loadSharingPolicies(medplum, projectId),
  ]);
  const sortedPatients = [...patients].sort((a, b) =>
    memberDisplayName(a).localeCompare(memberDisplayName(b)),
  );
  const myMembershipId = medplum.getProjectMembership()?.id;
  const profile = medplum.getProfile();
  const myName = profile ? getDisplayString(profile) : undefined;
  return {
    people: buildPeople({
      memberships,
      users,
      patients,
      project,
      policies,
      ...(myMembershipId ? { myMembershipId } : {}),
      ...(myName ? { myName } : {}),
    }),
    patients: sortedPatients,
    policies,
  };
}

export interface InviteInput {
  firstName: string;
  lastName: string;
  email: string;
  /** The family member this person is, or a new member to add (with an optional birth date). */
  member: { kind: 'existing'; patientId: string } | { kind: 'new'; birthDate: string };
  admin: boolean;
  sharing: Sharing;
}

/** Returns a message for the first problem with an invite, or undefined if it is ready to send. */
export function validateInvite(input: InviteInput): string | undefined {
  if (input.member.kind === 'existing' && !input.member.patientId) {
    return 'Choose who they are in the family.';
  }
  if (!input.firstName.trim()) {
    return 'Add their first name.';
  }
  if (!input.lastName.trim()) {
    return 'Add their last name.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    return 'Add their email address, like jane@example.com.';
  }
  return undefined;
}

export interface InviteLink {
  url: string;
  /** When the link stops working (ISO date-time). */
  expiresAt?: string;
}

/**
 * Invites a parent: adds them as a family member if they are new, then asks Medplum for a login
 * whose profile is their own Patient. Medplum would email a link, but Boshi servers usually have
 * no email set up, so it is told not to; the app shows the link for the inviter to send instead.
 */
export async function invitePerson(
  medplum: MedplumClient,
  input: InviteInput,
  policies: SharingPolicies,
  origin: string = window.location.origin,
): Promise<{ membership: ProjectMembership; link: InviteLink }> {
  const projectId = requireProjectId(medplum);
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const email = input.email.trim().toLowerCase();

  let patientId: string;
  if (input.member.kind === 'existing') {
    patientId = input.member.patientId;
  } else {
    const patient = await medplum.createResource(
      buildMemberPatient({ firstName, lastName, birthDate: input.member.birthDate }),
    );
    patientId = patient.id;
  }

  let result: unknown;
  try {
    result = await medplum.invite(projectId, {
      resourceType: 'Patient',
      firstName,
      lastName,
      email,
      sendEmail: false,
      membership: {
        profile: { reference: `Patient/${patientId}` },
        admin: input.admin,
        access: buildMembershipAccess(input.sharing, input.admin, policies, patientId),
      },
    });
  } catch (err) {
    throw new Error(friendlyInviteError(err), { cause: err });
  }
  if ((result as { resourceType?: string } | undefined)?.resourceType !== 'ProjectMembership') {
    throw new Error('The invite did not go through. Please try again.');
  }
  const membership = result as ProjectMembership;
  const link = await getPasswordLink(medplum, membership, email, origin);
  return { membership, link };
}

function friendlyInviteError(err: unknown): string {
  const message = normalizeErrorString(err);
  if (/already a member/i.test(message)) {
    return 'Someone with this email can already sign in to this household.';
  }
  if (/email/i.test(message) && /invalid|required/i.test(message)) {
    return 'Check the email address.';
  }
  return `The invite did not go through: ${message}`;
}

/**
 * A link where this person can choose a password: the unused invite link if there is one,
 * otherwise a new one-time link (Medplum's admin "reset password", which works for 1 hour).
 * Only for logins that belong to the household; admins can read those links' secrets.
 */
export async function getPasswordLink(
  medplum: MedplumClient,
  membership: ProjectMembership,
  email: string | undefined,
  origin: string = window.location.origin,
): Promise<InviteLink> {
  const projectId = requireProjectId(medplum);
  const userRef = membership.user.reference;
  if (!userRef) {
    throw new Error('This person has no login.');
  }
  const search = async () =>
    pickUsableRequest(
      await medplum.searchResources(
        'UserSecurityRequest',
        { user: userRef, _count: '50' },
        { cache: 'no-cache' },
      ),
    );
  let request = await search();
  if (!request) {
    // Medplum would also email this link if email were set up; without it, nothing is sent.
    await medplum.post(
      `admin/projects/${projectId}/members/${membership.id ?? ''}/resetpassword`,
      {},
    );
    request = await search();
  }
  if (!request?.id || !request.secret) {
    throw new Error("Couldn't make a link. Please try again.");
  }
  return {
    url: buildPasswordUrl(origin, request.id, request.secret, projectId, email),
    ...(request.expiresAt ? { expiresAt: request.expiresAt } : {}),
  };
}

/** The newest link that still works (not used, not expired, not an email check). */
export function pickUsableRequest(
  requests: readonly UserSecurityRequest[],
  now: Date = new Date(),
): UserSecurityRequest | undefined {
  return [...requests]
    .filter(
      (r) =>
        !r.used &&
        r.type !== 'verify-email' &&
        !!r.expiresAt &&
        new Date(r.expiresAt).getTime() > now.getTime() + 60_000,
    )
    .sort((a, b) => (b.meta?.lastUpdated ?? '').localeCompare(a.meta?.lastUpdated ?? ''))[0];
}

/** Our set-password page, plus the household (so a household login can sign in) and their email. */
export function buildPasswordUrl(
  origin: string,
  id: string,
  secret: string,
  projectId: string,
  email?: string,
): string {
  const url = new URL(
    `/setpassword/${encodeURIComponent(id)}/${encodeURIComponent(secret)}`,
    origin,
  );
  url.searchParams.set(HOUSEHOLD_PARAM, projectId);
  if (email) {
    url.searchParams.set('email', email);
  }
  return url.toString();
}

/** Removes someone's access. Medplum also deletes a login that belonged only to this household. */
export async function removeAccess(medplum: MedplumClient, person: Person): Promise<void> {
  const projectId = requireProjectId(medplum);
  await medplum.delete(`admin/projects/${projectId}/members/${person.membership.id ?? ''}`);
}

/** Saves what a person can see, and whether they are an admin (admins always see everyone). */
export async function saveAccess(
  medplum: MedplumClient,
  person: Person,
  sharing: Sharing,
  admin: boolean,
  policies: SharingPolicies,
): Promise<ProjectMembership> {
  return medplum.updateResource(applySharing(person.membership, sharing, admin, policies));
}

function requireProjectId(medplum: MedplumClient): string {
  const id = medplum.getProject()?.id;
  if (!id) {
    throw new Error('Not signed in to a household.');
  }
  return id;
}
