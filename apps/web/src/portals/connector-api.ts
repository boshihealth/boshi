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
  /** The person's name in the portal. */
  patientName?: string;
  connectedAt: string;
  /** When the portal needs a new sign-in. ISO date-time. */
  signInEndsAt: string;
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
  /** Epic's test portal, with made-up patients. */
  sandbox: boolean;
  connections: PortalConnection[];
}

export const loadConnections = (medplum: MedplumClient): Promise<ConnectionList> =>
  callBoshiService(medplum, CONNECTOR, 'GET', '/connections');

/** Starts connecting a member; returns the portal's sign-in address. */
export async function startConnection(medplum: MedplumClient, memberId: string): Promise<string> {
  const { url } = await callBoshiService<{ url: string }>(
    medplum,
    CONNECTOR,
    'POST',
    '/connections',
    { memberId },
  );
  return url;
}

/** Starts bringing a connection's records in; `loadConnections` then tells how it is going. */
export const bringInRecords = (medplum: MedplumClient, id: string): Promise<unknown> =>
  callBoshiService(medplum, CONNECTOR, 'POST', `/connections/${encodeURIComponent(id)}/sync`);

export const disconnectPortal = (medplum: MedplumClient, id: string): Promise<unknown> =>
  callBoshiService(medplum, CONNECTOR, 'DELETE', `/connections/${encodeURIComponent(id)}`);

/** Leaves Boshi for the portal's own sign-in page, which sends the person back to Settings. */
export function openPortal(url: string): void {
  window.location.assign(url);
}
