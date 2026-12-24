import { USAGE_DATA_EXTENSION_URL, isUsageDataOn, usageDataExtension } from '@boshi/fhir-model';
import type { MedplumClient } from '@medplum/core';
import type { Extension, Project } from '@medplum/fhirtypes';

/**
 * Exactly what Boshi would send, and never send, as anonymous usage data (PRD Key Logic 8, ADR-021).
 * Shown in setup and Settings; the README repeats it. Keep all three in step.
 * Nothing is sent yet: there is no collector. Only the household's choice is stored.
 */
export const USAGE_DATA_SENT = [
  'Which features are used, and how often',
  'Error reports, with no names or health details in them',
  'The version of Boshi and of the server',
] as const;

export const USAGE_DATA_NEVER_SENT = [
  'Health information of any kind',
  'Names, birth dates, emails or photos',
  'Anything that identifies your family or your server, such as addresses or record numbers',
] as const;

/** The project's extensions with the usage-data choice set (replacing any earlier choice). */
export function withUsageData(
  extensions: readonly Extension[] | undefined,
  on: boolean,
): Extension[] {
  return [
    ...(extensions ?? []).filter((e) => e.url !== USAGE_DATA_EXTENSION_URL),
    usageDataExtension(on),
  ];
}

/**
 * The household's usage-data choice. For a future sender: read the household Project and use this
 * (a server-wide setting such as BOSHI_USAGE_DATA=off, once it exists, must win over it).
 */
export function householdAllowsUsageData(project: Project | undefined): boolean {
  return isUsageDataOn(project);
}

/** Records the household's usage-data choice on its Project. Household admins only. */
export async function saveUsageData(medplum: MedplumClient, on: boolean): Promise<Project> {
  const projectId = medplum.getProject()?.id;
  if (!projectId) {
    throw new Error('No household is open.');
  }
  // auth/me's copy of the project has no extensions, so read the full resource.
  const project = await medplum.readResource('Project', projectId, { cache: 'no-cache' });
  return medplum.patchResource('Project', projectId, [
    { op: 'add', path: '/extension', value: withUsageData(project.extension, on) },
  ]);
}
