import type { LoginAuthenticationResponse, MedplumClient } from '@medplum/core';
import type { ProjectMembership } from '@medplum/fhirtypes';
import { rememberedHousehold, rememberHousehold } from './people/household-memory.ts';

/** Name Medplum gives its built-in server admin project (see Medplum's seed). */
export const SUPER_ADMIN_PROJECT_NAME = 'Super Admin';

export interface Credentials {
  email: string;
  password: string;
}

/**
 * Picks which project to sign in to when an account belongs to several.
 * A specific project wins; otherwise any household beats Medplum's admin project,
 * so the installer lands on the family's record and not the admin console.
 */
export function chooseMembership(
  memberships: readonly ProjectMembership[],
  preferredProjectId?: string,
): ProjectMembership | undefined {
  if (preferredProjectId) {
    const preferred = memberships.find(
      (m) => m.project.reference === `Project/${preferredProjectId}`,
    );
    if (preferred) {
      return preferred;
    }
  }
  return memberships.find((m) => m.project.display !== SUPER_ADMIN_PROJECT_NAME) ?? memberships[0];
}

/**
 * Signs in with email and password, choosing a project automatically (see chooseMembership).
 * The household is named in the request when known (given, in the URL or remembered on this
 * device), because Medplum only finds logins that belong to a household (invited parents) that way.
 */
export async function signIn(
  medplum: MedplumClient,
  credentials: Credentials,
  preferredProjectId?: string,
): Promise<void> {
  const projectId = preferredProjectId ?? rememberedHousehold();
  let response: LoginAuthenticationResponse;
  try {
    response = await medplum.startLogin(projectId ? { ...credentials, projectId } : credentials);
  } catch (err) {
    // A remembered household can be out of date (e.g. a reinstalled server); try without it.
    if (!projectId || preferredProjectId) {
      throw err;
    }
    response = await medplum.startLogin(credentials);
  }
  if (response.mfaRequired || response.mfaEnrollRequired) {
    throw new Error('This account uses two-step sign-in, which Boshi does not support yet.');
  }
  let code = response.code;
  if (!code && response.memberships) {
    const membership = chooseMembership(response.memberships, preferredProjectId);
    if (!membership?.id) {
      throw new Error('This account is not part of any household.');
    }
    const chosen = await medplum.post<LoginAuthenticationResponse>('auth/profile', {
      login: response.login,
      profile: membership.id,
    });
    code = chosen.code;
  }
  if (!code) {
    throw new Error('Sign-in did not complete. Please try again.');
  }
  await medplum.processCode(code);
  const project = medplum.getProject();
  if (project?.name !== SUPER_ADMIN_PROJECT_NAME) {
    rememberHousehold(project?.id);
  }
}
