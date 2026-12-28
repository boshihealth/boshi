import type { MedplumClient } from '@medplum/core';
import { callBoshiService } from '../people/accounts-api.ts';

/** Boshi's connector service (services/connector), on the web app's own address. */
const CONNECTOR = {
  base: '/api/connector',
  unreachable:
    'Boshi’s connector service isn’t answering, so patient portals can’t be managed right now. Whoever runs your Boshi server can check that it’s running.',
};

/** One member's connection to a portal. */
export interface PortalConnection {
  id: string;
  /** The member's Patient id. */
  memberId: string;
  portalName: string;
  /** Epic's test portal: the records are made up. */
  sandbox: boolean;
  /** The person's name in the portal. */
  patientName?: string;
  connectedAt: string;
  /** When the portal needs a new sign-in, unless it stays signed in. ISO date-time. */
  signInEndsAt: string;
  /** Boshi can go on reading for as long as the person allowed on the portal's page. */
  staysSignedIn: boolean;
  /** It did stay signed in, but the portal ended that: someone has to sign in again. */
  signInEnded?: boolean;
  /** Updates by itself every night, for as long as it stays signed in. */
  nightly: boolean;
  /** Records come in by themselves after each sign-in to the portal. */
  approved: boolean;
  /** Records are being brought in right now. */
  syncing?: { step: 'reading' | 'saving'; done?: number; total?: number };
  lastSync?: SyncResult;
  /** The last try stopped with an error. */
  syncFailed?: boolean;
}

/** How bringing records in went. */
export interface SyncResult {
  /** ISO date-time. */
  at: string;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  /** Kinds of records (FHIR types) that didn't fully come in. */
  problems: {
    type: string;
    reason: 'not-available' | 'failed' | 'not-saved' | 'file-missing';
  }[];
  /** The portal's sign-in ended before everything was read. */
  signInEnded: boolean;
}

export interface ConnectionList {
  /** False until whoever runs the server has set up portals. */
  ready: boolean;
  /** Epic's test portal, with made-up patients, can be connected. */
  testPortal: boolean;
  /** Hospitals' and clinics' own portals can be connected. */
  realPortals: boolean;
  connections: PortalConnection[];
}

/** A health system whose portal can be connected. */
export interface Portal {
  id: string;
  name: string;
  /** Two-letter codes of the states it is in. */
  states: string[];
  /** The hospital or city that matched the search, when the name didn't. */
  match?: string;
}

/** What to sign in to: a portal for a member, or an earlier connection again. */
export type PortalChoice = { memberId: string; portalId: string } | { connectionId: string };

/** The `portalId` of Epic's test portal. */
export const TEST_PORTAL_ID = 'test';

export const loadConnections = (medplum: MedplumClient): Promise<ConnectionList> =>
  callBoshiService(medplum, CONNECTOR, 'GET', '/connections');

/** Finds health systems by name, hospital or city. */
export async function searchPortals(medplum: MedplumClient, text: string): Promise<Portal[]> {
  const { portals } = await callBoshiService<{ portals: Portal[] }>(
    medplum,
    CONNECTOR,
    'GET',
    `/portals?search=${encodeURIComponent(text)}`,
  );
  return portals;
}

/** Starts a sign-in; returns the portal's sign-in address. */
export async function startConnection(
  medplum: MedplumClient,
  choice: PortalChoice,
): Promise<string> {
  const { url } = await callBoshiService<{ url: string }>(
    medplum,
    CONNECTOR,
    'POST',
    '/connections',
    choice,
  );
  return url;
}

/** Starts bringing a connection's records in; `loadConnections` then tells how it is going. */
export const bringInRecords = (medplum: MedplumClient, id: string): Promise<unknown> =>
  callBoshiService(medplum, CONNECTOR, 'POST', `/connections/${encodeURIComponent(id)}/sync`);

/** Turns a connection's nightly updates on or off. */
export const setNightlyUpdates = (
  medplum: MedplumClient,
  id: string,
  on: boolean,
): Promise<unknown> =>
  callBoshiService(medplum, CONNECTOR, 'POST', `/connections/${encodeURIComponent(id)}/nightly`, {
    on,
  });

export const disconnectPortal = (medplum: MedplumClient, id: string): Promise<unknown> =>
  callBoshiService(medplum, CONNECTOR, 'DELETE', `/connections/${encodeURIComponent(id)}`);

/** For a household about to be deleted: disconnects every portal in it. */
export const forgetPortals = (medplum: MedplumClient): Promise<unknown> =>
  callBoshiService(medplum, CONNECTOR, 'DELETE', '/household');

/** Leaves Boshi for the portal's own sign-in page, which sends the person back to Settings. */
export function openPortal(url: string): void {
  window.location.assign(url);
}
