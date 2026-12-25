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
  /** When the portal needs a new sign-in; missing when Boshi renews it. ISO date-time. */
  signInEndsAt?: string;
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

export const disconnectPortal = (medplum: MedplumClient, id: string): Promise<unknown> =>
  callBoshiService(medplum, CONNECTOR, 'DELETE', `/connections/${encodeURIComponent(id)}`);

/** Leaves Boshi for the portal's own sign-in page, which sends the person back to Settings. */
export function openPortal(url: string): void {
  window.location.assign(url);
}
