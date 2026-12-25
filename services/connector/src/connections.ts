import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { EPIC_SANDBOX_FHIR_URL } from './config.ts';
import { HouseholdLogins } from './household-login.ts';
import type { Medplum } from './medplum.ts';
import {
  authorizeUrl,
  discover,
  exchangeCode,
  patientName,
  PortalError,
  randomToken,
  readPortalPatient,
} from './smart.ts';
import type { Connection, Store } from './store.ts';

/** A refusal with a message that can be shown to the person as it is. */
export class ConnectorError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** What the web app shows about a connection. Never a token. */
export interface ConnectionSummary {
  id: string;
  memberId: string;
  portalName: string;
  /** The person's name in the portal, so a parent can see the right one was chosen. */
  patientName?: string;
  connectedAt: string;
  /** When the portal will ask for a new sign-in; missing when Boshi can renew it itself. */
  signInEndsAt?: string;
}

export interface ConnectionList {
  /** False until the installer has registered with Epic and added the settings. */
  ready: boolean;
  /** Only made-up patients: real family members' records can't come from here. */
  sandbox: boolean;
  connections: ConnectionSummary[];
}

/** How a portal sign-in ended; the web app shows a message for each. */
export type CallbackResult = 'connected' | 'cancelled' | 'expired' | 'other-member' | 'failed';

export interface ConnectionsOptions {
  medplum: Medplum;
  webOrigin: string;
  epicFhirUrl: string;
  epicClientId: string | undefined;
  /** Missing when there is no key to encrypt with. */
  store: Store | undefined;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}

/** A portal sign-in that has started and not come back yet. Kept in memory only. */
interface PendingSignIn {
  householdId: string;
  memberId: string;
  verifier: string;
  /** Hash of the cookie given to the browser that started it. */
  browserHash: Buffer;
  expiresAt: number;
}

export const SIGN_IN_MINUTES = 10;
const MAX_PENDING = 500;

const sha256 = (value: string) => createHash('sha256').update(value).digest();

export class Connections {
  private readonly options: ConnectionsOptions;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingSignIn>();
  private readonly logins: HouseholdLogins | undefined;

  constructor(options: ConnectionsOptions) {
    this.options = options;
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.logins = options.store && new HouseholdLogins(options.medplum, options.store);
  }

  async list(token: string): Promise<ConnectionList> {
    const householdId = await this.authorize(token);
    const { store, epicClientId, epicFhirUrl } = this.options;
    return {
      ready: !!store && !!epicClientId,
      sandbox: epicFhirUrl === EPIC_SANDBOX_FHIR_URL,
      connections: (store?.read().connections ?? [])
        .filter((c) => c.householdId === householdId)
        .map(summarize),
    };
  }

  /**
   * Starts connecting a member. Returns the portal's sign-in address, and a value for a cookie
   * that ties the sign-in to this browser.
   */
  async start(token: string, memberId: string): Promise<{ url: string; browser: string }> {
    const householdId = await this.authorize(token);
    const { epicClientId, epicFhirUrl, medplum } = this.options;
    if (!this.logins || !epicClientId) {
      throw new ConnectorError(
        503,
        'not_set_up',
        'Patient portals aren’t set up on this Boshi server yet.',
      );
    }
    // Checked with the admin's own rights: the member must be in the household they run.
    if (!(await medplum.readPatient(token, memberId))) {
      throw new ConnectorError(404, 'no_member', 'That family member wasn’t found.');
    }
    const limited = await this.logins.ensure(token, householdId);
    if (!(await medplum.readPatient(limited, memberId))) {
      throw new Error('The connector login cannot see the member.');
    }
    const endpoints = await this.portal(() => discover(epicFhirUrl, this.fetchFn));

    this.dropExpired();
    if (this.pending.size >= MAX_PENDING) {
      throw new ConnectorError(
        429,
        'rate_limited',
        'Too many requests. Please wait a few minutes.',
      );
    }
    const state = randomToken();
    const verifier = randomToken();
    const browser = randomToken();
    this.pending.set(state, {
      householdId,
      memberId,
      verifier,
      browserHash: sha256(browser),
      expiresAt: this.now() + SIGN_IN_MINUTES * 60_000,
    });
    return {
      browser,
      url: authorizeUrl(endpoints, {
        clientId: epicClientId,
        redirectUri: this.redirectUri,
        fhirUrl: epicFhirUrl,
        state,
        verifier,
      }),
    };
  }

  /** The person is back from the portal. Never throws: the result decides what they see. */
  async finish(params: URLSearchParams, browser: string | undefined): Promise<CallbackResult> {
    try {
      return await this.finishSignIn(params, browser);
    } catch (err) {
      this.options.log?.(
        `portal sign-in failed: ${err instanceof PortalError ? err.reason : 'internal error'}`,
      );
      return 'failed';
    }
  }

  async disconnect(token: string, id: string): Promise<void> {
    const householdId = await this.authorize(token);
    const { store } = this.options;
    const mine = (c: Connection) => c.id === id && c.householdId === householdId;
    if (!store?.read().connections.some(mine)) {
      throw new ConnectorError(404, 'not_found', 'That connection is already gone.');
    }
    await store.update((data) => {
      data.connections = data.connections.filter((c) => !mine(c));
    });
  }

  get redirectUri(): string {
    return `${this.options.webOrigin}/api/connector/callback`;
  }

  private async finishSignIn(
    params: URLSearchParams,
    browser: string | undefined,
  ): Promise<CallbackResult> {
    const state = params.get('state') ?? '';
    const signIn = this.pending.get(state);
    // Someone sent a link from their own sign-in would otherwise connect the wrong person's
    // records, so the browser that comes back must be the one that started. Checked before the
    // sign-in is used up, so a stranger with the link can't cancel it either.
    if (!signIn || !browser || !timingSafeEqual(sha256(browser), signIn.browserHash)) {
      return 'expired';
    }
    this.pending.delete(state);
    if (signIn.expiresAt <= this.now()) {
      return 'expired';
    }
    const portalError = params.get('error');
    if (portalError === 'access_denied') {
      return 'cancelled';
    }
    const code = params.get('code');
    const { store, epicClientId, epicFhirUrl } = this.options;
    if (!code || !store || !epicClientId) {
      const known = portalError && /^[a-z_]{1,40}$/.test(portalError) ? portalError : 'no code';
      throw new PortalError(`authorize: ${known}`);
    }

    const endpoints = await discover(epicFhirUrl, this.fetchFn);
    const requestedAt = this.now();
    const tokens = await exchangeCode(
      endpoints,
      { clientId: epicClientId, redirectUri: this.redirectUri, code, verifier: signIn.verifier },
      this.fetchFn,
    );
    const name = patientName(await readPortalPatient(epicFhirUrl, tokens, this.fetchFn));

    let result: CallbackResult = 'connected';
    await store.update((data) => {
      const sameHousehold = data.connections.filter(
        (c) => c.householdId === signIn.householdId && c.fhirUrl === epicFhirUrl,
      );
      if (
        sameHousehold.some(
          (c) => c.portalPatientId === tokens.patientId && c.memberId !== signIn.memberId,
        )
      ) {
        result = 'other-member';
        return;
      }
      // Connecting again replaces the member's earlier sign-in to the same portal.
      const earlier = sameHousehold.find((c) => c.memberId === signIn.memberId);
      data.connections = data.connections.filter((c) => c !== earlier);
      data.connections.push({
        id: earlier?.id ?? randomUUID(),
        householdId: signIn.householdId,
        memberId: signIn.memberId,
        fhirUrl: epicFhirUrl,
        portalPatientId: tokens.patientId,
        ...(name ? { portalPatientName: name } : {}),
        ...(tokens.scope ? { scope: tokens.scope } : {}),
        accessToken: tokens.accessToken,
        accessTokenExpiresAt: new Date(requestedAt + tokens.expiresInSeconds * 1000).toISOString(),
        ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        connectedAt: new Date(this.now()).toISOString(),
      });
    });
    return result;
  }

  /** Checks the caller's own Medplum token: a person who is an admin of the token's household. */
  private async authorize(token: string): Promise<string> {
    const me = token ? await this.options.medplum.me(token) : undefined;
    if (!me) {
      throw new ConnectorError(401, 'unauthorized', 'Please sign in again.');
    }
    if (!me.userRef.startsWith('User/') || !me.admin || me.superAdminProject) {
      throw new ConnectorError(
        403,
        'forbidden',
        'Only a household admin can manage patient portals.',
      );
    }
    return me.projectId;
  }

  private async portal<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (err instanceof PortalError) {
        this.options.log?.(`portal: ${err.reason}`);
        throw new ConnectorError(
          502,
          'portal_unavailable',
          'The patient portal isn’t answering. Please try again later.',
        );
      }
      throw err;
    }
  }

  private dropExpired(): void {
    for (const [state, signIn] of this.pending) {
      if (signIn.expiresAt <= this.now()) {
        this.pending.delete(state);
      }
    }
  }
}

function summarize(c: Connection): ConnectionSummary {
  return {
    id: c.id,
    memberId: c.memberId,
    portalName:
      c.fhirUrl === EPIC_SANDBOX_FHIR_URL ? 'Epic test portal' : new URL(c.fhirUrl).hostname,
    ...(c.portalPatientName ? { patientName: c.portalPatientName } : {}),
    connectedAt: c.connectedAt,
    ...(c.refreshToken ? {} : { signInEndsAt: c.accessTokenExpiresAt }),
  };
}
