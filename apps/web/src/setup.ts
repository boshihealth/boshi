import { HOUSEHOLD_EXTENSION } from '@boshi/fhir-model';
import type { MedplumClient } from '@medplum/core';
import type { Parameters, Patient, Project, ProjectMembership, User } from '@medplum/fhirtypes';
import { signIn, type Credentials } from './auth.ts';
import { buildMemberPatient, memberDisplayName, type MemberInput } from './household.ts';
import {
  checkDefaultLogin,
  DefaultLoginError,
  type DefaultLoginStatus,
} from './settings/defaultLogin.ts';
import { withUsageData } from './settings/usageData.ts';

export interface SetupRequest {
  householdName: string;
  /** Everyone in the family. The first is the person running setup ("You"). */
  members: readonly MemberInput[];
  /** Whether the household allows anonymous usage data (ADR-021). */
  usageData: boolean;
}

export type SetupStep = 'household' | 'members' | 'you' | 'switch';

/**
 * What setup has done so far. The setup page keeps it between tries, so trying again after an
 * error carries on where it stopped instead of making a second household.
 */
export interface SetupProgress {
  project?: Project;
  /** Patients created so far, in the order of `members`. */
  patientIds: string[];
  /** The installer's membership now uses their own Patient. */
  linked?: boolean;
}

/**
 * First-run setup, run in the browser by the server admin (the installer), who is also the
 * household's first member (ADR-016 follow-up):
 * 0. refuse to go on if Medplum's publicly known default login works (ADR-016);
 *    the setup page checks this on arrival too, so this is the last line of defence;
 * 1. create the household's Medplum Project, owned by the admin, and mark it as a household
 *    with its usage-data choice;
 * 2. add each family member as a Patient in the household (a server admin may say which
 *    project a new resource belongs to);
 * 3. make the admin's household membership use their own Patient as its profile, and delete the
 *    Practitioner profile Medplum made for it, so the admin is one person, not two;
 * 4. sign in to the household, which now opens as the admin's own record.
 * Only the server admin may create projects, so this needs the admin's own login; no server
 * secret is ever sent to the browser. Doing everything as server admin first means the single
 * sign-in at the end lands on the finished household.
 */
export async function runSetup(
  medplum: MedplumClient,
  credentials: Credentials,
  request: SetupRequest,
  onStep: (step: SetupStep) => void = () => undefined,
  checkLogin: (baseUrl: string) => Promise<DefaultLoginStatus> = checkDefaultLogin,
  progress: SetupProgress = { patientIds: [] },
): Promise<Project> {
  onStep('household');
  if (!progress.project) {
    const loginStatus = await checkLogin(medplum.getBaseUrl());
    if (loginStatus !== 'safe') {
      throw new DefaultLoginError(loginStatus);
    }
  }
  const me = await medplum.get<{ user: User }>('auth/me');
  const userId = me.user.id ?? '';
  if (!progress.project) {
    const created = await medplum.post<Project | Parameters>(medplum.fhirUrl('Project', '$init'), {
      resourceType: 'Parameters',
      parameter: [
        { name: 'name', valueString: request.householdName.trim() },
        { name: 'owner', valueReference: { reference: `User/${userId}` } },
      ],
    });
    const project = unwrapProject(created);
    progress.project = await medplum.updateResource<Project>({
      ...project,
      extension: withUsageData(
        [...(project.extension ?? []), HOUSEHOLD_EXTENSION],
        request.usageData,
      ),
    });
  }
  const projectId = progress.project.id;
  if (!projectId) {
    throw new Error('The server did not return the new household.');
  }

  onStep('members');
  for (const member of request.members.slice(progress.patientIds.length)) {
    const patient = buildMemberPatient(member);
    const created = await medplum.createResource<Patient>({
      ...patient,
      meta: { ...patient.meta, project: projectId },
    });
    progress.patientIds.push(created.id);
  }

  onStep('you');
  const youId = progress.patientIds[0];
  if (!progress.linked && youId) {
    const membership = await medplum.searchOne('ProjectMembership', {
      project: `Project/${projectId}`,
      user: `User/${userId}`,
    });
    if (!membership) {
      throw new Error("Couldn't find your place in the new household. Please try again.");
    }
    const you = request.members[0];
    await linkMembershipToPatient(medplum, membership, {
      resourceType: 'Patient',
      id: youId,
      ...(you ? { name: [{ given: [you.firstName.trim()], family: you.lastName.trim() }] } : {}),
    });
    progress.linked = true;
  }

  onStep('switch');
  await signIn(medplum, credentials, projectId);
  return progress.project;
}

/**
 * Makes a login's household membership use this Patient as its profile, then deletes the
 * Practitioner profile it had (the one Medplum makes when it creates a project), so the person
 * is one family member, not a separate "practitioner". The membership keeps its admin flag and
 * access policy: Medplum's Admin policy has no patient limits, so an admin still sees everyone.
 * Medplum lets a project admin (or the server admin) change a membership's profile; it won't
 * delete a profile a membership still points to, so the order matters.
 */
export async function linkMembershipToPatient(
  medplum: MedplumClient,
  membership: ProjectMembership,
  patient: Patient,
): Promise<ProjectMembership> {
  const previous = membership.profile.reference;
  const updated = await medplum.updateResource<ProjectMembership>({
    ...membership,
    profile: {
      reference: `Patient/${patient.id ?? ''}`,
      display: memberDisplayName(patient),
    },
  });
  if (previous?.startsWith('Practitioner/')) {
    try {
      await medplum.deleteResource('Practitioner', previous.slice('Practitioner/'.length));
    } catch {
      // Harmless if it stays (e.g. something else points to it); nothing uses it any more.
    }
  }
  return updated;
}

/** $init returns the Project, either directly or wrapped in Parameters. */
export function unwrapProject(result: Project | Parameters): Project {
  if (result.resourceType === 'Project') {
    return result;
  }
  const resource = result.parameter?.find((p) => p.name === 'return')?.resource;
  if (resource?.resourceType !== 'Project') {
    throw new Error('The server did not return the new household.');
  }
  return resource;
}

/** The signed-in admin's name for the "You" row; Medplum's seeded "Medplum Admin" is left blank. */
export function installerName(user: User | undefined): { firstName: string; lastName: string } {
  const firstName = user?.firstName.trim() ?? '';
  const lastName = user?.lastName.trim() ?? '';
  if (firstName === 'Medplum' && lastName === 'Admin') {
    return { firstName: '', lastName: '' };
  }
  return { firstName, lastName };
}
