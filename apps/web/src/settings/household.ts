import type { MedplumClient } from '@medplum/core';
import type { Project } from '@medplum/fhirtypes';
import { validateHouseholdName } from '../household.ts';

/** Only household admins may change settings (Medplum project admins; the server admin too). */
export function canChangeSettings(medplum: MedplumClient): boolean {
  return medplum.isProjectAdmin() || medplum.isSuperAdmin();
}

/**
 * Renames the household (its Medplum Project), then refreshes the signed-in session so the new
 * name shows everywhere, including the header. Household admins only: Medplum lets a project admin
 * update their own Project, except a few server-only fields.
 */
export async function renameHousehold(medplum: MedplumClient, name: string): Promise<Project> {
  const error = validateHouseholdName(name);
  if (error) {
    throw new Error(error);
  }
  const projectId = medplum.getProject()?.id;
  if (!projectId) {
    throw new Error('No household is open.');
  }
  const updated = await medplum.patchResource('Project', projectId, [
    { op: 'add', path: '/name', value: name.trim() },
  ]);
  await refreshSession(medplum);
  return updated;
}

/**
 * Re-reads the signed-in session (`auth/me`) so `getProject()` has the latest name.
 * MedplumClient keeps its refresh private; setActiveLogin with the same login is the public way to
 * trigger it, and it also updates the project name stored for the login. MedplumProvider listens
 * for the refresh and re-renders the app.
 */
export async function refreshSession(medplum: MedplumClient): Promise<void> {
  const login = medplum.getActiveLogin();
  if (login) {
    await medplum.setActiveLogin(login);
  }
}
