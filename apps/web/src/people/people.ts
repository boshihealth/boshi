import { getDisplayString, type MedplumClient } from '@medplum/core';
import type { Patient, Project, ProjectMembership, User } from '@medplum/fhirtypes';
import { buildMemberPatient, memberDisplayName } from '../household.ts';
import { updateRememberedHousehold } from '../households/households.ts';
import { loadMyHouseholds } from '../households/linked.ts';
import { linkMembershipToPatient } from '../setup.ts';
import { callAccounts, type InviteLink, type LoginStatus } from './accounts-api.ts';
import {
  applySharing,
  buildMembershipAccess,
  loadSharingPolicies,
  readSharing,
  type Sharing,
  type SharingPolicies,
} from './sharing.ts';

export type { InviteLink } from './accounts-api.ts';

/** Someone who can sign in to the household. */
export interface Person {
  membership: ProjectMembership;
  name: string;
  email?: string;
  admin: boolean;
  /** Invited, but has not chosen a password yet. */
  pending: boolean;
  /** While pending: when their invite link stops working, and whether it already has. */
  invite?: { expiresAt?: string; expired: boolean };
  /**
   * Whether this admin can send them a new invite or a new-password link. Not when their login is
   * also in a household this admin doesn't run, or when the accounts service can't be reached.
   */
  canSendLink: boolean;
  isYou: boolean;
  /** The installer, who owns the household; Medplum never lets them be removed. */
  isOwner: boolean;
  /** The family member this login belongs to, if any. */
  patientId?: string;
  /** What they can see; undefined if set up outside Boshi. */
  sharing?: Sharing;
  /** Other households their login is in (the same person there), by name. */
  alsoIn: string[];
}

const PROFILE_TYPES = ['Patient/', 'Practitioner/', 'RelatedPerson/'];

/** Turns memberships into the people list. Bots and apps (which also have memberships) are left out. */
export function buildPeople(input: {
  memberships: readonly ProjectMembership[];
  users: readonly User[];
  patients: readonly Patient[];
  project: Project;
  /** Login status from the accounts service; without it nobody shows as pending. */
  logins?: readonly LoginStatus[];
  myMembershipId?: string;
  /** The signed-in person's name, used when their membership has none. */
  myName?: string;
  policies?: SharingPolicies;
}): Person[] {
  const users = new Map(input.users.map((u) => [`User/${u.id ?? ''}`, u]));
  const patients = new Map(input.patients.map((p) => [`Patient/${p.id ?? ''}`, p]));
  const logins = new Map((input.logins ?? []).map((l) => [l.membershipId, l]));
  return input.memberships
    .filter((m) => PROFILE_TYPES.some((t) => m.profile.reference?.startsWith(t)))
    .map((membership): Person => {
      const userRef = membership.user.reference ?? '';
      const user = users.get(userRef);
      const profileRef = membership.profile.reference ?? '';
      const patient = patients.get(profileRef);
      const email = user?.email ?? membership.user.display;
      const isYou = !!input.myMembershipId && membership.id === input.myMembershipId;
      const login = logins.get(membership.id ?? '');
      const pending = !!login && !login.joined;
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
        pending,
        ...(pending && login.invite ? { invite: login.invite } : {}),
        canSendLink: !!login?.canSendLink,
        alsoIn: login?.alsoIn ?? [],
        isYou,
        isOwner: !!userRef && input.project.owner?.reference === userRef,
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

/** "Invite expires Dec 31", "Invite expired", or undefined when there is nothing to say. */
export function describeInvite(person: Person): string | undefined {
  if (!person.pending || !person.invite) {
    return undefined;
  }
  if (person.invite.expired || !person.invite.expiresAt) {
    return 'Invite expired';
  }
  return `Invite expires ${formatDay(person.invite.expiresAt)}`;
}

/** "Dec 31". */
export function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Why this person's access can't be removed, or undefined if it can. */
export function whyCannotRemove(person: Person, people: readonly Person[]): string | undefined {
  if (person.isYou) {
    return "You can't remove yourself.";
  }
  if (person.isOwner) {
    return 'The person who set up this household has access until they hand it over.';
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
  /** Set when the accounts service couldn't say who has joined (links can't be made either). */
  loginsError?: string;
}

/** Loads everyone who can sign in. Needs a household admin. */
export async function loadPeople(medplum: MedplumClient): Promise<PeopleData> {
  const projectId = requireProjectId(medplum);
  const options = { cache: 'no-cache' } as const;
  let loginsError: string | undefined;
  const [memberships, users, patients, project, policies, logins] = await Promise.all([
    medplum.searchResources('ProjectMembership', { _count: '200' }, options),
    // Only logins that belong to this household are readable; others show their membership's details.
    medplum.searchResources('User', { _count: '200' }, options),
    medplum.searchResources('Patient', { _count: '200' }, options),
    medplum.readResource('Project', projectId),
    loadSharingPolicies(medplum, projectId),
    loadLogins(medplum).catch((err: unknown) => {
      loginsError = err instanceof Error ? err.message : 'Couldn’t check who has joined.';
      return undefined;
    }),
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
      ...(logins ? { logins } : {}),
      ...(myMembershipId ? { myMembershipId } : {}),
      ...(myName ? { myName } : {}),
    }),
    patients: sortedPatients,
    policies,
    ...(loginsError ? { loginsError } : {}),
  };
}

/** Who has joined, and invite expiry, from the accounts service. */
export async function loadLogins(medplum: MedplumClient): Promise<LoginStatus[]> {
  const result = await callAccounts<{ logins: LoginStatus[] }>(medplum, 'GET', '/memberships');
  return result.logins;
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

/**
 * How an invite went (from the accounts service):
 * - `link`: send them this link (it works once, for 7 days);
 * - `existing`: their email already has a password on this server, so they just sign in;
 * - `pending-elsewhere`: another household invited them and they haven't joined yet: the link
 *   they got from there works here too.
 */
export type InviteResult =
  | { kind: 'link'; membershipId: string; link: InviteLink }
  | { kind: 'existing'; membershipId: string }
  | { kind: 'pending-elsewhere'; membershipId: string };

/**
 * Invites a parent: adds them as a family member if they are new, then asks the accounts service
 * for a login whose profile is their own Patient.
 *
 * Logins belong to the server (`scope: 'server'`), so the same person can join other households
 * and sign in from any device. A household admin can't read the set-password link Medplum makes
 * for such a login, so the accounts service (which has the server's admin rights, and checks that
 * the caller is an admin of this household) makes the invite and returns Medplum's own one-time
 * link, which works for 7 days. Nothing is emailed: Boshi servers usually have no email set up.
 */
export async function invitePerson(
  medplum: MedplumClient,
  input: InviteInput,
  policies: SharingPolicies,
): Promise<InviteResult> {
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  let patientId: string;
  if (input.member.kind === 'existing') {
    patientId = input.member.patientId;
  } else {
    const patient = await medplum.createResource(
      buildMemberPatient({ firstName, lastName, birthDate: input.member.birthDate }),
    );
    patientId = patient.id;
  }
  return sendInvite(medplum, {
    firstName,
    lastName,
    email: input.email.trim().toLowerCase(),
    patientId,
    admin: input.admin,
    access: buildMembershipAccess(input.sharing, input.admin, policies, patientId),
  });
}

function sendInvite(
  medplum: MedplumClient,
  body: {
    firstName: string;
    lastName: string;
    email: string;
    patientId: string;
    admin: boolean;
    access: ReturnType<typeof buildMembershipAccess>;
  },
): Promise<InviteResult> {
  return callAccounts<InviteResult>(medplum, 'POST', '/invites', body);
}

/** Someone being added to another household the inviter is an admin of. */
export interface OtherHouseholdInvite {
  householdName: string;
  /** A client signed in to that household (see clientForHousehold). */
  client: MedplumClient;
}

/**
 * Adds the person to another household too, as a new family member there (each household keeps
 * its own records). They get the same admin choice; if they are not an admin, they see everyone
 * there when they see everyone here, otherwise only themselves until that household's admin
 * shares more. Their login already exists by now, so the link from the first invite covers both.
 */
export async function inviteToOtherHousehold(
  other: OtherHouseholdInvite,
  input: InviteInput,
  birthDate: string,
): Promise<InviteResult> {
  const medplum = other.client;
  const projectId = requireProjectId(medplum);
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const policies = await loadSharingPolicies(medplum, projectId);
  const patient = await medplum.createResource(
    buildMemberPatient({ firstName, lastName, birthDate }),
  );
  const sharing: Sharing =
    input.sharing.kind === 'everyone' ? input.sharing : { kind: 'some', patientIds: [] };
  return sendInvite(medplum, {
    firstName,
    lastName,
    email: input.email.trim().toLowerCase(),
    patientId: patient.id,
    admin: input.admin,
    access: buildMembershipAccess(sharing, input.admin, policies, patient.id),
  });
}

/** A new 7-day invite link for someone who hasn't joined yet; earlier links stop working. */
export async function resendInvite(medplum: MedplumClient, person: Person): Promise<InviteLink> {
  const result = await callAccounts<{ link: InviteLink }>(
    medplum,
    'POST',
    `/memberships/${encodeURIComponent(person.membership.id ?? '')}/invite`,
  );
  return result.link;
}

/**
 * A one-time link for choosing a new password, for 24 hours; earlier links stop working. Their
 * current password keeps working until the link is used.
 */
export async function resetPassword(medplum: MedplumClient, person: Person): Promise<InviteLink> {
  const result = await callAccounts<{ link: InviteLink }>(
    medplum,
    'POST',
    `/memberships/${encodeURIComponent(person.membership.id ?? '')}/password-reset`,
  );
  return result.link;
}

/**
 * Changes the email address someone else signs in with. If they hadn't joined yet, the invite they
 * have stops working, so this returns a new one to send (or nothing if that didn't work: the list
 * of users offers it too).
 */
export async function changeEmailOf(
  medplum: MedplumClient,
  person: Person,
  email: string,
): Promise<InviteLink | undefined> {
  const path = `/memberships/${encodeURIComponent(person.membership.id ?? '')}/email`;
  await callAccounts(medplum, 'POST', path, { email });
  return person.pending ? resendInvite(medplum, person).catch(() => undefined) : undefined;
}

/**
 * Whether the signed-in person is not linked to a family member yet: households set up before the
 * installer became the first member left them with a separate Practitioner profile.
 */
export function needsThisIsMe(medplum: MedplumClient): boolean {
  return medplum.getProfile()?.resourceType === 'Practitioner';
}

/**
 * "This is me": makes the signed-in person's membership use this family member as its profile,
 * like setup does for a new household, then refreshes the session so the app shows them as that
 * member. Needs a household admin (Medplum lets admins change memberships in their household).
 */
export async function linkMeToMember(medplum: MedplumClient, patient: Patient): Promise<void> {
  const membershipId = medplum.getProjectMembership()?.id;
  if (!membershipId) {
    throw new Error('Not signed in to a household.');
  }
  const membership = await medplum.readResource('ProjectMembership', membershipId, {
    cache: 'no-cache',
  });
  await linkMembershipToPatient(medplum, membership, patient);
  // Save the login under its new profile, which also re-reads the session.
  const login = medplum.getActiveLogin();
  if (login) {
    await medplum.setActiveLogin({
      ...login,
      profile: { reference: `Patient/${patient.id ?? ''}` },
    });
  }
  updateRememberedHousehold(medplum);
  // Now that the login has a family member here, link it to them in their other households.
  // Best effort: the accounts service links them again whenever it is next asked.
  await loadMyHouseholds(medplum).catch(() => undefined);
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
