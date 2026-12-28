import type { MedplumClient } from '@medplum/core';
import { callAccounts } from '../people/accounts-api.ts';
import { refreshSession } from '../settings/household.ts';

/**
 * Linked profiles (PRD Data model → Household and people). Someone in several households has one
 * login, and a family member record in each that carries the same Boshi person ID. The accounts
 * service links them (it can see every household; the browser only sees the open one) and keeps
 * the person's own details the same in each. Records stay in the household they were added to.
 */

/** One of the signed-in person's households. */
export interface MyHousehold {
  householdId: string;
  name: string;
  /** Their own family member in that household. */
  patientId: string;
  admin: boolean;
  /** The household that is open. */
  current: boolean;
}

/**
 * The signed-in person's households, linking their member records first (safe to repeat). Empty
 * if their login isn't linked to a family member anywhere. If the open household was being handed
 * over to them, this is what makes it theirs.
 */
export async function loadMyHouseholds(medplum: MedplumClient): Promise<MyHousehold[]> {
  const { households, tookOver } = await callAccounts<{
    households: MyHousehold[];
    tookOver?: boolean;
  }>(medplum, 'POST', '/me/households');
  if (tookOver) {
    // They may have been an ordinary member until now.
    await refreshSession(medplum);
  }
  return households;
}

/**
 * Copies the signed-in person's name, birth date and sex from their record in the open household
 * to their records in their other households. Returns the names of the households that changed.
 */
export async function syncMyDetails(medplum: MedplumClient): Promise<string[]> {
  const { updated } = await callAccounts<{ updated: string[] }>(
    medplum,
    'POST',
    '/me/details-sync',
  );
  return updated;
}

/**
 * Starts another household on this server, with the signed-in person as its admin and first
 * member. The accounts service makes it: Medplum lets only the server's admin make a project.
 */
export function createHousehold(
  medplum: MedplumClient,
  input: { name: string; usageData: boolean },
): Promise<{ householdId: string; name: string }> {
  return callAccounts(medplum, 'POST', '/me/households/new', input);
}

/** "the Lee household", "the Lee and Kim households", "the Lee, Kim and Ota households". */
export function householdNames(names: readonly string[]): string {
  const last = names.at(-1) ?? '';
  const joined = names.length <= 1 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
  return `the ${joined} ${names.length === 1 ? 'household' : 'households'}`;
}

/** The family member the signed-in person is in the open household, if their login has one. */
export function myPatientId(medplum: MedplumClient): string | undefined {
  const profile = medplum.getProfile();
  return profile?.resourceType === 'Patient' ? profile.id : undefined;
}
