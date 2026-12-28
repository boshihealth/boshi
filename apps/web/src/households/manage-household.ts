import type { MedplumClient } from '@medplum/core';
import { callAccounts, type InviteLink } from '../people/accounts-api.ts';
import type { InviteResult } from '../people/people.ts';
import { forgetPortals } from '../portals/connector-api.ts';
import {
  currentHousehold,
  knownHouseholds,
  rememberHouseholds,
  switchHousehold,
} from './households.ts';

/**
 * What the accounts service does for a whole household: handing it to someone else, starting one
 * for someone else, and deleting it. Medplum lets only the server's admin do these.
 */

export interface HandOverStatus {
  /** Whether the signed-in person set up this household: only they can hand it over. */
  allowed: boolean;
  /** Started, and the new admin hasn't opened the household yet. */
  pending?: { membershipId: string; name: string; email?: string; joined: boolean };
}

export const loadHandOver = (medplum: MedplumClient): Promise<HandOverStatus> =>
  callAccounts(medplum, 'GET', '/household/hand-over');

/** `email` is for a family member without a login. */
export const startHandOver = (
  medplum: MedplumClient,
  input: { patientId: string; email?: string },
): Promise<InviteResult> => callAccounts(medplum, 'POST', '/household/hand-over', input);

export const cancelHandOver = (medplum: MedplumClient): Promise<unknown> =>
  callAccounts(medplum, 'POST', '/household/hand-over/cancel', {});

/** A new link for the person taking over; earlier ones stop working. */
export async function newHandOverLink(
  medplum: MedplumClient,
  membershipId: string,
): Promise<InviteLink> {
  const path = `/memberships/${encodeURIComponent(membershipId)}/invite`;
  return (await callAccounts<{ link: InviteLink }>(medplum, 'POST', path)).link;
}

/** Whether the signed-in person set up this server. */
export async function runsServer(medplum: MedplumClient): Promise<boolean> {
  return (await callAccounts<{ runsServer: boolean }>(medplum, 'GET', '/me/server')).runsServer;
}

export interface HouseholdForOther {
  name: string;
  firstName: string;
  lastName: string;
  email: string;
}

/** Starts a household the signed-in person won't be in. The same details again make a new link. */
export const createHouseholdFor = (
  medplum: MedplumClient,
  input: HouseholdForOther,
): Promise<InviteResult> => callAccounts(medplum, 'POST', '/me/households/for-other', input);

/**
 * Deletes the open household for good, then opens another one this device has a login for, or signs
 * out. Returns whether the server had finished: if not, it goes on by itself.
 */
export async function deleteHousehold(medplum: MedplumClient, name: string): Promise<boolean> {
  const open = currentHousehold(medplum);
  // First, while there is still an admin to ask: nothing may bring in records after this.
  await forgetPortals(medplum);
  const { done } = await callAccounts<{ done: boolean }>(medplum, 'POST', '/household/delete', {
    name,
  });
  const others = knownHouseholds(medplum).filter((h) => h.projectId !== open?.projectId);
  rememberHouseholds(others);
  for (const other of others) {
    if (await switchHousehold(medplum, other)) {
      return done;
    }
  }
  await medplum.signOut().catch(() => {
    // The server ended this sign-in with the household.
    medplum.clear();
  });
  return done;
}
