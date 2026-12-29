import type { MedplumClient } from '@medplum/core';

/**
 * Boshi's accounts service (services/accounts), on the web app's own address: Vite's dev server
 * forwards /api to it, as a reverse proxy will in production.
 */
export const ACCOUNTS_BASE = '/api/accounts';

/** A failed call, with a message that can be shown as it is. */
export class AccountsApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const UNREACHABLE =
  'Boshi’s accounts service isn’t answering, so links can’t be made right now. Whoever runs your Boshi server can check that it’s running.';

/** When an invite or new-password link stops working. */
export interface InviteLink {
  url: string;
  /** The same link for the home network, when `url` needs a VPN. */
  homeUrl?: string;
  /** ISO date-time. */
  expiresAt: string;
}

/** From GET /memberships: one login in the household. */
export interface LoginStatus {
  membershipId: string;
  joined: boolean;
  invite?: { expiresAt?: string; expired: boolean };
  canSendLink: boolean;
  /** The other households this login is in, by name: the same person there (linked profiles). */
  alsoIn?: string[];
}

/**
 * Calls the accounts service with the signed-in person's own Medplum token; the service checks
 * with Medplum that they are an admin of the household that token is for (or, under /me, that
 * the request is about themselves).
 */
export function callAccounts<T>(
  medplum: MedplumClient,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<T> {
  return callBoshiService(
    medplum,
    { base: ACCOUNTS_BASE, unreachable: UNREACHABLE },
    method,
    path,
    body,
  );
}

/** Calls one of Boshi's own services with the signed-in person's Medplum token. */
export async function callBoshiService<T>(
  medplum: MedplumClient,
  service: { base: string; unreachable: string },
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  await medplum.refreshIfExpired().catch(() => undefined);
  const token = medplum.getAccessToken();
  if (!token) {
    throw new AccountsApiError(401, 'unauthorized', 'Please sign in again.');
  }
  let response: Response;
  try {
    response = await fetch(`${service.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
    });
  } catch {
    throw new AccountsApiError(0, 'unreachable', service.unreachable);
  }
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const error = parsed as { error?: string; message?: string } | undefined;
    if (!error?.message) {
      // Not the service's own answer: the proxy couldn't reach it.
      throw new AccountsApiError(response.status, 'unreachable', service.unreachable);
    }
    throw new AccountsApiError(response.status, error.error ?? 'error', error.message);
  }
  return parsed as T;
}
