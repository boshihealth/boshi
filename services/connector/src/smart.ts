import { createHash, generateKeyPair, randomBytes, sign } from 'node:crypto';
import { promisify } from 'node:util';
import type { Patient } from '@medplum/fhirtypes';

// Signing in to a patient portal: SMART App Launch 2, standalone launch, public client with PKCE.
// https://hl7.org/fhir/smart-app-launch/app-launch.html

type Fetch = typeof fetch;

/** `reason` is safe to log: fixed words, an HTTP status or an OAuth error code, never portal text. */
export class PortalError extends Error {
  readonly reason: string;
  /** The portal answered, and said no. Otherwise it had a problem, and may say yes later. */
  readonly refused: boolean;
  constructor(reason: string, refused = false) {
    super(`Portal: ${reason}`);
    this.reason = reason;
    this.refused = refused;
  }
}

export interface Endpoints {
  authorize: string;
  token: string;
}

export interface PortalTokens {
  accessToken: string;
  expiresInSeconds: number;
  refreshToken?: string;
  scope?: string;
  /** The person whose records were chosen in the portal. */
  patientId: string;
}

/**
 * What keeps a sign-in going without the person: a key of this server's own, registered with the
 * portal right after they signed in. It works for as long as they allowed on the portal's page.
 */
export interface PortalKey {
  /** The ID the portal gave this key. */
  clientId: string;
  /** PEM (PKCS #8). */
  privateKey: string;
  keyId: string;
}

/**
 * What Boshi asks the portal for: who is signing in. For Epic, which records an app may read is
 * set by the read-only APIs chosen when it is registered, not here, and it returns the person
 * chosen. Asking for record permissions here as well may make Epic refuse the request.
 */
export const SCOPES = ['openid', 'fhirUser'];

const TIMEOUT_MS = 20_000;

/** An unguessable value, safe in URLs and cookies. */
export const randomToken = () => randomBytes(32).toString('base64url');

export const pkceChallenge = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');

/** Reads where to sign in from the portal's own published settings. */
export async function discover(
  fhirUrl: string,
  clientId: string,
  fetchFn: Fetch,
): Promise<Endpoints> {
  const body = (await getJson(
    `${fhirUrl}/.well-known/smart-configuration`,
    // Epic can use other addresses for some apps, and tells only when it knows which app asks.
    { headers: { 'epic-client-id': clientId } },
    'settings',
    fetchFn,
  )) as {
    authorization_endpoint?: unknown;
    token_endpoint?: unknown;
    code_challenge_methods_supported?: unknown;
  };
  const methods = body.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes('S256')) {
    throw new PortalError('settings: no PKCE support');
  }
  return {
    authorize: httpsUrl(body.authorization_endpoint),
    token: httpsUrl(body.token_endpoint),
  };
}

export function authorizeUrl(
  endpoints: Endpoints,
  request: {
    clientId: string;
    redirectUri: string;
    fhirUrl: string;
    state: string;
    verifier: string;
  },
): string {
  const url = new URL(endpoints.authorize);
  for (const [name, value] of Object.entries({
    response_type: 'code',
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    scope: SCOPES.join(' '),
    state: request.state,
    // The server the token is for, so a fake portal can't collect tokens for a real one.
    aud: request.fhirUrl,
    code_challenge: pkceChallenge(request.verifier),
    code_challenge_method: 'S256',
  })) {
    url.searchParams.set(name, value);
  }
  return url.href;
}

export async function exchangeCode(
  endpoints: Endpoints,
  request: { clientId: string; redirectUri: string; code: string; verifier: string },
  fetchFn: Fetch,
): Promise<PortalTokens> {
  const body = (await getJson(
    endpoints.token,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: request.code,
        redirect_uri: request.redirectUri,
        client_id: request.clientId,
        code_verifier: request.verifier,
      }).toString(),
    },
    'token',
    fetchFn,
  )) as Record<string, unknown>;
  return readTokens(body);
}

function readTokens(body: Record<string, unknown>): PortalTokens {
  const accessToken = text(body.access_token);
  const patientId = text(body.patient);
  if (!accessToken) {
    throw new PortalError('token: none returned');
  }
  if (!patientId) {
    throw new PortalError('token: no patient chosen');
  }
  const refreshToken = text(body.refresh_token);
  const scope = text(body.scope);
  const seconds = Number(body.expires_in);
  return {
    accessToken,
    // OAuth lets a server leave the lifetime out; assume a short one.
    expiresInSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 300,
    patientId,
    ...(refreshToken ? { refreshToken } : {}),
    ...(scope ? { scope } : {}),
  };
}

/**
 * Registers a new key for this sign-in (OAuth dynamic client registration, as Epic describes under
 * "Offline Access for Native and Browser-Based Applications"). Epic lets the first access token be
 * used once for this, so it must come before anything else, and a new token is needed after it.
 */
export async function registerKey(
  endpoints: Endpoints,
  request: { clientId: string; accessToken: string },
  fetchFn: Fetch,
): Promise<PortalKey> {
  const { publicKey, privateKey } = await promisify(generateKeyPair)('rsa', {
    modulusLength: 2048,
  });
  const { kty, n, e } = publicKey.export({ format: 'jwk' });
  const keyId = randomToken();
  const body = (await getJson(
    // Epic's documented address, next to the one for tokens. Its published settings leave it out.
    endpoints.token.replace(/\/token$/, '/register'),
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${request.accessToken}`,
      },
      body: JSON.stringify({
        software_id: request.clientId,
        jwks: { keys: [{ kty, n, e, kid: keyId }] },
      }),
    },
    'register',
    fetchFn,
  )) as Record<string, unknown>;
  const clientId = text(body.client_id);
  if (!clientId) {
    throw new PortalError('register: no client ID');
  }
  return {
    clientId,
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    keyId,
  };
}

/** Gets a new access token with a registered key (RFC 7523), for the person who signed in. */
export async function renewTokens(
  endpoints: Endpoints,
  key: PortalKey,
  patientId: string,
  now: number,
  fetchFn: Fetch,
): Promise<PortalTokens> {
  const seconds = Math.floor(now / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ alg: 'RS384', typ: 'JWT', kid: key.keyId })}.${part({
    iss: key.clientId,
    sub: key.clientId,
    aud: endpoints.token,
    jti: randomToken(),
    iat: seconds,
    nbf: seconds,
    exp: seconds + 240,
  })}`;
  const signature = sign('sha384', Buffer.from(unsigned), key.privateKey).toString('base64url');
  const body = (await getJson(
    endpoints.token,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
        client_id: key.clientId,
      }).toString(),
    },
    'renew',
    fetchFn,
  )) as Record<string, unknown>;
  const tokens = readTokens({ patient: patientId, ...body });
  if (tokens.patientId !== patientId) {
    throw new PortalError('renew: another patient', true);
  }
  return tokens;
}

/** Reads the chosen person from the portal, which proves the sign-in works. */
export async function readPortalPatient(
  fhirUrl: string,
  tokens: PortalTokens,
  fetchFn: Fetch,
): Promise<Patient> {
  const patient = (await getJson(
    `${fhirUrl}/Patient/${encodeURIComponent(tokens.patientId)}`,
    { headers: { authorization: `Bearer ${tokens.accessToken}` } },
    'patient',
    fetchFn,
  )) as Partial<Patient>;
  if (patient.resourceType !== 'Patient' || patient.id !== tokens.patientId) {
    throw new PortalError('patient: unexpected answer');
  }
  return patient as Patient;
}

export function patientName(patient: Patient): string | undefined {
  const name = patient.name?.find((n) => n.use === 'official') ?? patient.name?.[0];
  return (
    name?.text ?? ([...(name?.given ?? []), name?.family].filter(Boolean).join(' ') || undefined)
  );
}

async function getJson(
  url: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
  step: string,
  fetchFn: Fetch,
): Promise<object> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      ...init,
      headers: { accept: 'application/fhir+json, application/json', ...init.headers },
      // Never follow a redirect with a code or token in hand.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new PortalError(`${step}: no answer`);
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code = text((body as { error?: unknown } | undefined)?.error);
    const known = code && /^[a-z_]{1,40}$/.test(code) ? ` ${code}` : '';
    throw new PortalError(
      `${step}: HTTP ${String(response.status)}${known}`,
      // Not 408 or 429: those say "later", not "no".
      [400, 401, 403, 404].includes(response.status),
    );
  }
  if (typeof body !== 'object' || body === null) {
    throw new PortalError(`${step}: unreadable answer`);
  }
  return body;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

function httpsUrl(value: unknown): string {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : undefined;
  if (url?.protocol !== 'https:') {
    throw new PortalError('settings: no secure sign-in address');
  }
  return url.href;
}
