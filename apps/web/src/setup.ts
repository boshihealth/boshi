import { HOUSEHOLD_EXTENSION } from '@boshi/fhir-model';
import type { MedplumClient } from '@medplum/core';
import type { Parameters, Project, User } from '@medplum/fhirtypes';
import { signIn, type Credentials } from './auth.ts';
import { buildMemberPatient, type MemberInput } from './household.ts';

export interface SetupRequest {
  householdName: string;
  members: readonly MemberInput[];
}

export type SetupStep = 'household' | 'switch' | 'members';

/**
 * First-run setup, run in the browser by the server admin (the installer):
 * 1. create the household's Medplum Project, owned by the admin, and mark it as a household;
 * 2. sign in again, this time to the new household;
 * 3. add each family member as a Patient.
 * Only the server admin may create projects, so this needs the admin's own login;
 * no server secret is ever sent to the browser.
 */
export async function runSetup(
  medplum: MedplumClient,
  credentials: Credentials,
  request: SetupRequest,
  onStep: (step: SetupStep) => void = () => undefined,
): Promise<Project> {
  onStep('household');
  const me = await medplum.get<{ user: User }>('auth/me');
  const created = await medplum.post<Project | Parameters>(medplum.fhirUrl('Project', '$init'), {
    resourceType: 'Parameters',
    parameter: [
      { name: 'name', valueString: request.householdName.trim() },
      { name: 'owner', valueReference: { reference: `User/${me.user.id ?? ''}` } },
    ],
  });
  const project = unwrapProject(created);
  await medplum.updateResource<Project>({
    ...project,
    extension: [...(project.extension ?? []), HOUSEHOLD_EXTENSION],
  });

  onStep('switch');
  await signIn(medplum, credentials, project.id);

  onStep('members');
  for (const member of request.members) {
    await medplum.createResource(buildMemberPatient(member));
  }
  return project;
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
