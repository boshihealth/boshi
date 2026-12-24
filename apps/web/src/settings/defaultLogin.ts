import { concatUrls } from '@medplum/core';

/**
 * Medplum's publicly known first admin login. Medplum creates it on first start unless the server
 * is given another one; Boshi's deploy/compose.yaml always gives another one (from deploy/.env).
 */
export const DEFAULT_LOGIN = { email: 'admin@example.com', password: 'medplum_admin' } as const;

/**
 * - `safe`: the server turned the default login down.
 * - `unsafe`: the default login works; anyone who knows it could take over the server.
 * - `unknown`: the server could not be asked (offline, busy, or an unexpected answer).
 */
export type DefaultLoginStatus = 'safe' | 'unsafe' | 'unknown';

/**
 * Asks the Medplum server whether the default login still works, without touching the signed-in
 * session: a bare request to `auth/login` that sends and keeps no cookies or tokens, and never
 * exchanges the code it may get back.
 *
 * What Medplum 5.3.1 does (server `auth/login` → `tryLogin`): a wrong password, or no such user,
 * is a 400 "Email or password is invalid". A right one returns 200 with a `login` id (and a `code`
 * or a list of `memberships`), and records an unused Login. Medplum has no per-account lockout for
 * password sign-in (only a per-address rate limit on /auth/), so a failed check cannot lock anyone
 * out, even if the installer's own email is admin@example.com.
 */
export async function checkDefaultLogin(
  baseUrl: string,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<DefaultLoginStatus> {
  let response: Response;
  try {
    response = await fetchFn(concatUrls(baseUrl, 'auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      body: JSON.stringify({ ...DEFAULT_LOGIN, scope: 'openid' }),
    });
  } catch {
    return 'unknown';
  }
  if (response.ok) {
    const body = (await response.json().catch(() => undefined)) as { login?: unknown } | undefined;
    return body?.login ? 'unsafe' : 'unknown';
  }
  // 400 is Medplum's answer to wrong credentials; 401/403 also mean "not let in".
  // 429 (rate limited) and 5xx say nothing about the login, so ask again later.
  return [400, 401, 403].includes(response.status) ? 'safe' : 'unknown';
}

/** Thrown by setup when the default login still works or could not be checked. */
export class DefaultLoginError extends Error {
  readonly status: Exclude<DefaultLoginStatus, 'safe'>;
  constructor(status: Exclude<DefaultLoginStatus, 'safe'>) {
    super(
      status === 'unsafe'
        ? "Medplum's publicly known admin login still works on this server. Change it before setting up."
        : "Could not check the server's admin login. Please try again.",
    );
    this.name = 'DefaultLoginError';
    this.status = status;
  }
}
