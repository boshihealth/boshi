import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { EPIC_SANDBOX_FHIR_URL } from './config.ts';
import { epic } from './epic.ts';
import { HouseholdLogins } from './household-login.ts';
import { MedplumError, type Medplum } from './medplum.ts';
import { PortalReader } from './portal-reader.ts';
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
import { syncRecords, type SyncProgress, type SyncResult } from './sync.ts';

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
  /** When the portal will ask for a new sign-in. */
  signInEndsAt: string;
  /** Records come in by themselves after each sign-in to the portal. */
  approved: boolean;
  /** Records are being brought in right now. */
  syncing?: SyncProgress;
  lastSync?: SyncResult & { at: string };
  /** The last try stopped with an error; what it had saved is kept. */
  syncFailed?: true;
}

export interface ConnectionList {
  /** False until the installer has registered with Epic and added the settings. */
  ready: boolean;
  /** Only made-up patients: real family members' records can't come from here. */
  sandbox: boolean;
  connections: ConnectionSummary[];
}

/** How a portal sign-in ended; the web app shows a message for each. */
export type CallbackResult =
  'connected' | 'updating' | 'cancelled' | 'expired' | 'other-member' | 'failed';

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
  /** Waits between tries; replaced in tests. */
  wait?: (ms: number) => Promise<unknown>;
}

interface SyncState {
  /** Missing once it has stopped with an error. */
  progress?: SyncProgress;
  stop: AbortController;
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
  /** Record imports under way or stopped by an error, by connection. Kept in memory only. */
  private readonly syncs = new Map<string, SyncState>();
  /**
   * The last import for each member. The next one waits for it, even when it is being stopped: two
   * at once could both add the same record.
   */
  private readonly turns = new Map<string, Promise<void>>();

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
        .map((c) => summarize(c, this.syncs.get(c.id))),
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
    this.syncs.get(id)?.stop.abort();
    this.syncs.delete(id);
    await store.update((data) => {
      data.connections = data.connections.filter((c) => !mine(c));
    });
  }

  /**
   * Starts bringing in a connected member's records, and returns at once: it can take minutes.
   * `list` tells how it is going. Asking again while it runs changes nothing.
   */
  async sync(token: string, id: string): Promise<void> {
    const householdId = await this.authorize(token);
    const { store, medplum } = this.options;
    const connection = store
      ?.read()
      .connections.find((c) => c.id === id && c.householdId === householdId);
    if (!store || !this.logins || !connection) {
      throw new ConnectorError(404, 'not_found', 'That connection is already gone.');
    }
    if (this.syncs.get(id)?.progress) {
      return;
    }
    if (Date.parse(connection.accessTokenExpiresAt) <= this.now()) {
      throw new ConnectorError(
        409,
        'sign_in_again',
        'The portal sign-in has ended. Connect again, then bring in the records.',
      );
    }
    if (!(await medplum.readPatient(token, connection.memberId))) {
      throw new ConnectorError(404, 'no_member', 'That family member wasn’t found.');
    }
    // Also brings the login's limits up to date, while an admin is here to do it.
    await this.logins.ensure(token, householdId);
    await store.update((data) => {
      const saved = data.connections.find((c) => c.id === id);
      // Only for the person this admin saw: another sign-in may have come in between.
      if (saved?.portalPatientId === connection.portalPatientId) {
        saved.approvedAt ??= new Date(this.now()).toISOString();
      }
    });
    this.beginSync(store, this.logins, id);
  }

  /** Starts an import on its own, unless one with this sign-in is already running. */
  private beginSync(store: Store, logins: HouseholdLogins, id: string): void {
    const connection = store.read().connections.find((c) => c.id === id);
    if (!connection || !isApproved(connection) || this.syncs.get(id)?.progress) {
      return;
    }
    const state: SyncState = { progress: { step: 'reading' }, stop: new AbortController() };
    this.syncs.set(id, state);
    const { memberId } = connection;
    const turn = (this.turns.get(memberId) ?? Promise.resolve())
      .then(() => this.runSync(store, logins, connection, state))
      .finally(() => {
        if (this.turns.get(memberId) === turn) {
          this.turns.delete(memberId);
        }
      });
    this.turns.set(memberId, turn);
  }

  private async runSync(
    store: Store,
    logins: HouseholdLogins,
    connection: Connection,
    state: SyncState,
  ): Promise<void> {
    const { id, fhirUrl } = connection;
    const { signal } = state.stop;
    const { wait, log } = this.options;
    try {
      signal.throwIfAborted();
      const result = await syncRecords({
        plugin: epic,
        portal: new PortalReader({
          fhirUrl,
          accessToken: connection.accessToken,
          fetch: this.fetchFn,
          signal,
          ...(wait ? { wait } : {}),
        }),
        session: logins.session(connection.householdId),
        fhirUrl,
        portalName: portalName(fhirUrl),
        portalPatientId: connection.portalPatientId,
        memberId: connection.memberId,
        signal,
        onProgress: (progress) => {
          state.progress = progress;
        },
      });
      // Stopped at the very end: how the next one goes is what counts.
      signal.throwIfAborted();
      await store.update((data) => {
        const saved = data.connections.find((c) => c.id === id);
        if (saved) {
          saved.lastSync = { ...result, at: new Date(this.now()).toISOString() };
        }
      });
      if (this.syncs.get(id) === state) {
        this.syncs.delete(id);
      }
      const { added, updated, unchanged, skipped } = result;
      log?.(
        [
          `records in: ${String(added)} added, ${String(updated)} updated, ${String(unchanged)} unchanged, ${String(skipped)} skipped`,
          ...result.problems.map((p) => `${p.type} ${p.reason}`),
          ...(result.signInEnded ? ['sign-in ended'] : []),
        ].join('; '),
      );
    } catch (err) {
      delete state.progress;
      if (!signal.aborted) {
        // Only messages this service wrote: anything else could quote a record.
        log?.(
          `records in: stopped, ${err instanceof MedplumError ? err.message : 'internal error'}`,
        );
      }
    }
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
    let id = '';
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
      const samePerson = earlier?.portalPatientId === tokens.patientId ? earlier : undefined;
      const approvedAt = samePerson && (samePerson.approvedAt ?? samePerson.lastSync?.at);
      id = earlier?.id ?? randomUUID();
      data.connections = data.connections.filter((c) => c !== earlier);
      data.connections.push({
        id,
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
        ...(approvedAt ? { approvedAt } : {}),
        ...(samePerson?.lastSync ? { lastSync: samePerson.lastSync } : {}),
      });
    });
    const connection = store.read().connections.find((c) => c.id === id);
    if (!connection) {
      return result;
    }
    // An import still running has the earlier sign-in: stop it, and start over with this one.
    this.syncs.get(id)?.stop.abort();
    this.syncs.delete(id);
    if (!this.logins || !isApproved(connection)) {
      return 'connected';
    }
    this.beginSync(store, this.logins, id);
    return 'updating';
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

const portalName = (fhirUrl: string) =>
  fhirUrl === EPIC_SANDBOX_FHIR_URL ? 'Epic test portal' : new URL(fhirUrl).hostname;

/** Connections from before `approvedAt` was kept: records only ever came in when an admin chose it. */
const isApproved = (c: Connection) => !!(c.approvedAt ?? c.lastSync);

function summarize(c: Connection, sync: SyncState | undefined): ConnectionSummary {
  return {
    id: c.id,
    memberId: c.memberId,
    portalName: portalName(c.fhirUrl),
    ...(c.portalPatientName ? { patientName: c.portalPatientName } : {}),
    connectedAt: c.connectedAt,
    signInEndsAt: c.accessTokenExpiresAt,
    approved: isApproved(c),
    ...(sync?.progress ? { syncing: sync.progress } : {}),
    ...(c.lastSync ? { lastSync: c.lastSync } : {}),
    ...(sync && !sync.progress ? { syncFailed: true } : {}),
  };
}
