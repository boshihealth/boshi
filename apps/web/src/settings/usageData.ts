import { USAGE_DATA_EXTENSION_URL, isUsageDataOn, usageDataExtension } from '@boshi/fhir-model';
import type { Feature } from '@boshi/usage';
import type { MedplumClient } from '@medplum/core';
import type { Extension, Project } from '@medplum/fhirtypes';

/**
 * What Boshi sends, and never sends, as anonymous usage data (PRD Key Logic 8, ADR-021), in plain
 * words. @boshi/usage has the exact list. Shown in setup and Settings; deploy/README.md and
 * website/privacy.html repeat it. Keep them all in step.
 */
export const USAGE_DATA_SENT = [
  'Which main pages are opened, and how often',
  'When something is added, but never what. For example, we’d know you added something to the Summary, but not whether it was a medication or an allergy.',
  'Which features are used in Settings',
  'When Boshi has an error: what kind, and where in its code',
  'The versions of Boshi and Medplum',
  'A random ID for your household, used for nothing else, so we can count households',
] as const;

export const USAGE_DATA_NEVER_SENT = [
  'Health information of any kind',
  'Names, birth dates, emails or photos',
  'What you type or search for, or which records you open',
  'Your street address, record numbers, or anything else that says who you are',
] as const;

/** How it is sent, and who else handles it. */
export const USAGE_DATA_HOW =
  'Your Boshi server sends one summary a day. Like any internet request, it carries your home’s internet address, which our delivery vendor (Cloudflare) sees. We don’t keep it. Our analytics vendor (PostHog) stores the summary without it.';

/** What is counted, in plain words and the order to show it. */
export const FEATURE_NAMES: readonly (readonly [Feature, string])[] = [
  ['page.home', 'Opened Home'],
  ['page.summary', 'Opened Summary'],
  ['page.documents', 'Opened Documents'],
  ['page.labs-and-logs', 'Opened Labs & Logs'],
  ['page.care-team', 'Opened Care Team'],
  ['page.settings', 'Opened Settings'],
  ['add.summary-record', 'Added a summary record'],
  ['add.log', 'Added a log'],
  ['add.document', 'Added a document'],
  ['add.care-provider', 'Added a care provider'],
  ['add.appointment', 'Added an appointment'],
  ['add.reminder', 'Added a reminder'],
  ['add.family-member', 'Added a family member'],
  ['settings.rename-household', 'Renamed the household'],
  ['settings.invite', 'Invited someone'],
  ['settings.new-link', 'Made a new invite or password link'],
  ['settings.change-access', 'Changed what someone can see'],
  ['settings.remove-access', 'Removed someone’s access'],
  ['settings.portal-connect', 'Started a patient portal sign-in'],
  ['settings.portal-update', 'Brought in portal records'],
  ['settings.portal-nightly', 'Changed nightly updates'],
  ['settings.portal-disconnect', 'Disconnected a portal'],
  ['settings.export', 'Exported records'],
  ['settings.import', 'Imported records'],
  ['settings.backup', 'Made a backup'],
  ['settings.backup-passphrase', 'Set the backup passphrase'],
  ['settings.switch-household', 'Switched households'],
];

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
 * The household's usage-data choice. The accounts service, which does the sending, reads it from
 * the same Project; BOSHI_USAGE_DATA=off there wins over it.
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
