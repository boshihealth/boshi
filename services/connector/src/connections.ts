import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { EPIC_SANDBOX_FHIR_URL } from './config.ts';
import { epic } from './epic.ts';
import type { HealthSystemMatch, HealthSystems } from './health-systems.ts';
import { HouseholdLogins } from './household-login.ts';
import { MedplumError, type Medplum } from './medplum.ts';
import { lastDue, NIGHTLY_RETRY_MS, NIGHTLY_TRIES } from './nightly.ts';
import { PortalReader } from './portal-reader.ts';
import {
  authorizeUrl,
  discover,
  exchangeCode,
  patientName,
  PortalError,
  randomToken,
  readPortalPatient,
  registerKey,
  renewTokens,
  type Endpoints,
  type PortalKey,
  type PortalTokens,
} from './smart.ts';
import type { Connection, RecordKind, Store, StoreData } from './store.ts';
import { syncRecords, type SyncProgress, type SyncResult } from './sync.ts';

/**
 * Who is asking. A household admin manages every member's portals; anyone else, only the portals
 * of their own record.
 */
interface Caller {
  householdId: string;
  /** Set for someone who isn't an admin: the only member whose portals they may touch. */
  onlyMemberId?: string;
}

const mayUse = (caller: Caller, c: Pick<Connection, 'householdId' | 'memberId'>) =>
  c.householdId === caller.householdId &&
  (!caller.onlyMemberId || c.memberId === caller.onlyMemberId);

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
  /** Epic's test portal: the records are made up. */
  sandbox: boolean;
  /** The person's name in the portal, so a parent can see the right one was chosen. */
  patientName?: string;
  connectedAt: string;
  /** When the portal will ask for a new sign-in, unless it stays signed in. */
  signInEndsAt: string;
  /** Boshi can go on reading for as long as the person allowed on the portal's page. */
  staysSignedIn: boolean;
  /** It did stay signed in, but the portal ended that: someone has to sign in again. */
  signInEnded?: true;
  /** Updates by itself every night, for as long as it stays signed in. */
  nightly: boolean;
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
  /** Epic's test portal can be connected. Only made-up patients. */
  testPortal: boolean;
  /** Real health systems can be connected. */
  realPortals: boolean;
  connections: ConnectionSummary[];
}

/** Whose portal to connect: a new one for a member, or an earlier connection again. */
export type PortalChoice = { memberId: string; portalId: string } | { connectionId: string };

/** The `portalId` of Epic's test portal; any other is a health system's ID. */
export const TEST_PORTAL_ID = 'test';

/** How a portal sign-in ended; the web app shows a message for each. */
export type CallbackResult =
  'connected' | 'updating' | 'cancelled' | 'expired' | 'other-member' | 'failed';

export interface ConnectionsOptions {
  medplum: Medplum;
  webOrigin: string;
  /** Boshi's client ID for Epic's test portal, and the one for real portals. */
  epicTestClientId: string | undefined;
  epicClientId: string | undefined;
  healthSystems: HealthSystems;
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
  fhirUrl: string;
  portalName?: string;
  verifier: string;
  /** Hash of the cookie given to the browser that started it. */
  browserHash: Buffer;
  expiresAt: number;
}

export const SIGN_IN_MINUTES = 10;
const MAX_PENDING = 500;
/** Reading everything can take many minutes, so an import doesn't start on a token about to end. */
const RENEW_WITH_LESS_THAN_MS = 30 * 60_000;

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
  /** Portals where asking to stay signed in spoiled the sign-in: the next one goes without. */
  private readonly withoutKey = new Set<string>();
  /** How often each connection was tried by itself since it was last due. Kept in memory only. */
  private readonly nights = new Map<string, { due: number; tries: number; nextAt: number }>();
  private lookingForDue = false;

  constructor(options: ConnectionsOptions) {
    this.options = options;
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.logins = options.store && new HouseholdLogins(options.medplum, options.store);
  }

  async list(token: string): Promise<ConnectionList> {
    const caller = await this.authorize(token);
    const { store, epicTestClientId, epicClientId } = this.options;
    if (!caller.onlyMemberId) {
      await this.prepareLogin(token, caller.householdId);
    }
    return {
      ready: !!store && !!(epicTestClientId ?? epicClientId),
      testPortal: !!store && !!epicTestClientId,
      realPortals: !!store && !!epicClientId,
      connections: (store?.read().connections ?? [])
        .filter((c) => mayUse(caller, c))
        .map((c) => summarize(c, this.syncs.get(c.id))),
    };
  }

  /** Finds health systems by name, hospital or city. */
  async searchPortals(token: string, typed: string): Promise<HealthSystemMatch[]> {
    await this.authorize(token);
    return this.options.healthSystems.search(typed);
  }

  /**
   * Starts connecting a member. Returns the portal's sign-in address, and a value for a cookie
   * that ties the sign-in to this browser.
   */
  async start(token: string, choice: PortalChoice): Promise<{ url: string; browser: string }> {
    const caller = await this.authorize(token);
    const { householdId } = caller;
    const { medplum, store } = this.options;
    const { memberId, fhirUrl, portalName } = this.chosen(caller, choice);
    if (caller.onlyMemberId && memberId !== caller.onlyMemberId) {
      throw new ConnectorError(403, 'forbidden', 'You can only connect your own patient portal.');
    }
    const clientId = this.clientIdFor(fhirUrl);
    if (!store || !this.logins || !clientId) {
      throw new ConnectorError(
        503,
        'not_set_up',
        fhirUrl === EPIC_SANDBOX_FHIR_URL
          ? 'Epic’s test portal isn’t set up on this Boshi server.'
          : 'Real patient portals aren’t set up on this Boshi server yet.',
      );
    }
    refuseMixing(store.read(), memberId, fhirUrl);
    // Checked with the person's own rights: the member must be in their household.
    if (!(await medplum.readPatient(token, memberId))) {
      throw new ConnectorError(404, 'no_member', 'That family member wasn’t found.');
    }
    const limited = await this.connectorLogin(token, caller);
    if (!(await medplum.readPatient(limited, memberId))) {
      throw new Error('The connector login cannot see the member.');
    }
    const endpoints = await this.portal(() => discover(fhirUrl, clientId, this.fetchFn));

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
      fhirUrl,
      ...(portalName ? { portalName } : {}),
      verifier,
      browserHash: sha256(browser),
      expiresAt: this.now() + SIGN_IN_MINUTES * 60_000,
    });
    return {
      browser,
      url: authorizeUrl(endpoints, {
        clientId,
        redirectUri: this.redirectUri,
        fhirUrl,
        state,
        verifier,
      }),
    };
  }

  /**
   * The member and portal to sign in to. The address only ever comes from Boshi's own list or an
   * earlier connection, never from the request.
   */
  private chosen(
    caller: Caller,
    choice: PortalChoice,
  ): Pick<Connection, 'memberId' | 'fhirUrl' | 'portalName'> {
    if ('connectionId' in choice) {
      const earlier = this.options.store
        ?.read()
        .connections.find((c) => c.id === choice.connectionId && mayUse(caller, c));
      if (!earlier) {
        throw new ConnectorError(404, 'not_found', 'That connection is already gone.');
      }
      return earlier;
    }
    const { memberId, portalId } = choice;
    if (portalId === TEST_PORTAL_ID) {
      return { memberId, fhirUrl: EPIC_SANDBOX_FHIR_URL };
    }
    const system = this.options.healthSystems.get(portalId);
    if (!system) {
      throw new ConnectorError(404, 'no_portal', 'That hospital or clinic wasn’t found.');
    }
    return { memberId, fhirUrl: system.url, portalName: system.name };
  }

  private clientIdFor(fhirUrl: string): string | undefined {
    const { epicTestClientId, epicClientId } = this.options;
    return fhirUrl === EPIC_SANDBOX_FHIR_URL ? epicTestClientId : epicClientId;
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
    const caller = await this.authorize(token);
    const { store } = this.options;
    const mine = (c: Connection) => c.id === id && mayUse(caller, c);
    if (!store?.read().connections.some(mine)) {
      throw new ConnectorError(404, 'not_found', 'That connection is already gone.');
    }
    this.syncs.get(id)?.stop.abort();
    this.syncs.delete(id);
    this.nights.delete(id);
    await store.update((data) => {
      data.connections.filter(mine).forEach((c) => {
        rememberKind(data, c);
      });
      data.connections = data.connections.filter((c) => !mine(c));
    });
  }

  /** The household is being deleted: drops its portals, and the connector's own login there. */
  async forgetHousehold(token: string): Promise<void> {
    const { householdId, onlyMemberId } = await this.authorize(token);
    if (onlyMemberId) {
      throw new ConnectorError(403, 'forbidden', 'Only a household admin can do this.');
    }
    for (const [state, signIn] of this.pending) {
      if (signIn.householdId === householdId) {
        this.pending.delete(state);
      }
    }
    const { store } = this.options;
    const mine = (c: Connection) => c.householdId === householdId;
    for (const { id } of store?.read().connections.filter(mine) ?? []) {
      this.syncs.get(id)?.stop.abort();
      this.syncs.delete(id);
      this.nights.delete(id);
    }
    await store?.update((data) => {
      // Still needed if the household isn't deleted after all.
      data.connections.filter(mine).forEach((c) => {
        rememberKind(data, c);
      });
      data.connections = data.connections.filter((c) => !mine(c));
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete data.logins[householdId];
    });
  }

  /**
   * Starts bringing in a connected member's records, and returns at once: it can take minutes.
   * `list` tells how it is going. Asking again while it runs changes nothing.
   */
  async sync(token: string, id: string): Promise<void> {
    const caller = await this.authorize(token);
    const { store, medplum } = this.options;
    const connection = store?.read().connections.find((c) => c.id === id && mayUse(caller, c));
    if (!store || !this.logins || !connection) {
      throw new ConnectorError(404, 'not_found', 'That connection is already gone.');
    }
    if (this.syncs.get(id)?.progress) {
      return;
    }
    refuseMixing(store.read(), connection.memberId, connection.fhirUrl);
    if (!connection.key && Date.parse(connection.accessTokenExpiresAt) <= this.now()) {
      throw new ConnectorError(
        409,
        'sign_in_again',
        'The portal sign-in has ended. Connect again, then bring in the records.',
      );
    }
    if (!(await medplum.readPatient(token, connection.memberId))) {
      throw new ConnectorError(404, 'no_member', 'That family member wasn’t found.');
    }
    await this.connectorLogin(token, caller);
    await store.update((data) => {
      const saved = data.connections.find((c) => c.id === id);
      // Only for the person who was seen: another sign-in may have come in between.
      if (saved?.portalPatientId === connection.portalPatientId) {
        saved.approvedAt ??= new Date(this.now()).toISOString();
        rememberKind(data, saved);
      }
    });
    this.beginSync(store, this.logins, id);
  }

  /** Turns nightly updates on or off for one connection. */
  async setNightly(token: string, id: string, on: boolean): Promise<void> {
    const caller = await this.authorize(token);
    const { store } = this.options;
    const mine = (c: Connection) => c.id === id && mayUse(caller, c);
    if (!store?.read().connections.some(mine)) {
      throw new ConnectorError(404, 'not_found', 'That connection is already gone.');
    }
    await store.update((data) => {
      const saved = data.connections.find(mine);
      if (saved && on) {
        delete saved.nightly;
      } else if (saved) {
        saved.nightly = false;
      }
    });
  }

  /**
   * Starts one nightly update that is due, if nothing else is coming in. Called every minute, so
   * the rest follow one by one. Never throws.
   */
  async updateDue(): Promise<void> {
    if (this.lookingForDue) {
      return;
    }
    this.lookingForDue = true;
    try {
      await this.startDue();
    } catch (err) {
      // Medplum not answering is no news: it may still be starting. The next look tries again.
      if (!(err instanceof MedplumError)) {
        this.options.log?.('nightly update: internal error');
      }
    } finally {
      this.lookingForDue = false;
    }
  }

  private async startDue(): Promise<void> {
    const { store, medplum, log } = this.options;
    const { logins } = this;
    const busy = () => [...this.syncs.values()].some((s) => s.progress);
    const next = store?.read().connections.find((c) => this.isDue(c));
    if (!store || !logins || !next || busy()) {
      return;
    }
    const { id, householdId, memberId } = next;
    // Nobody is signed in at night, so this uses the connector's own limited login.
    const login = await logins.signIn(householdId);
    const allowed = !!login && !!(await medplum.readPatient(login, memberId));
    // Things may have changed meanwhile: disconnected, switched off, or updating already.
    const connection = store.read().connections.find((c) => c.id === id);
    if (!connection || !this.isDue(connection) || busy()) {
      return;
    }
    const due = lastDue(id, this.now());
    const earlier = this.nights.get(id);
    const tries = (earlier?.due === due ? earlier.tries : 0) + 1;
    if (!allowed) {
      // Trying again tonight won't help. An admin who chooses Update now makes a lost login again.
      this.nights.set(id, { due, tries: NIGHTLY_TRIES, nextAt: 0 });
      const reason = login
        ? 'the family member wasn’t found'
        : 'the connector login no longer works';
      log?.(`nightly update: skipped, ${reason}`);
      return;
    }
    this.nights.set(id, { due, tries, nextAt: this.now() + NIGHTLY_RETRY_MS });
    log?.(`nightly update: try ${String(tries)} of ${String(NIGHTLY_TRIES)}`);
    this.beginSync(store, logins, id);
  }

  private isDue(c: Connection): boolean {
    if (!c.key || c.nightly === false || !isApproved(c) || !this.clientIdFor(c.fhirUrl)) {
      return false;
    }
    const now = this.now();
    const due = lastDue(c.id, now);
    const night = this.nights.get(c.id);
    const tried = night?.due === due ? night : undefined;
    if (tried && (tried.tries >= NIGHTLY_TRIES || now < tried.nextAt)) {
      return false;
    }
    if (!c.lastSync || Date.parse(c.lastSync.at) < due) {
      return true;
    }
    // It has updated since. If that was by itself, get what the portal couldn't give then.
    return !!tried && c.lastSync.problems.some((p) => p.reason === 'failed');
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
      const accessToken = await this.freshToken(store, connection);
      signal.throwIfAborted();
      const result = await syncRecords({
        plugin: epic,
        portal: new PortalReader({
          fhirUrl,
          accessToken,
          fetch: this.fetchFn,
          signal,
          ...(wait ? { wait } : {}),
        }),
        session: logins.session(connection.householdId),
        fhirUrl,
        portalName: nameOf(connection),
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
        const known = err instanceof MedplumError || err instanceof PortalError;
        log?.(`records in: stopped, ${known ? err.message : 'internal error'}`);
      }
    }
  }

  /** The connection's access token, or a new one if it is about to end and Boshi has a key. */
  private async freshToken(store: Store, connection: Connection): Promise<string> {
    const { id, key, fhirUrl, portalPatientId } = connection;
    const left = Date.parse(connection.accessTokenExpiresAt) - this.now();
    const clientId = this.clientIdFor(fhirUrl);
    if (!key || !clientId || left > RENEW_WITH_LESS_THAN_MS) {
      return connection.accessToken;
    }
    const endpoints = await discover(fhirUrl, clientId, this.fetchFn);
    const requestedAt = this.now();
    let tokens: PortalTokens;
    try {
      tokens = await renewTokens(endpoints, key, portalPatientId, requestedAt, this.fetchFn);
    } catch (err) {
      if (err instanceof PortalError && err.refused) {
        // The time the person allowed is over, or they took it back: ask for a new sign-in.
        await store.update((data) => {
          const saved = data.connections.find((c) => c.id === id);
          if (saved?.key?.clientId === key.clientId) {
            delete saved.key;
            saved.signInEnded = true;
          }
        });
      }
      if (left > 0 && err instanceof PortalError) {
        return connection.accessToken;
      }
      throw err;
    }
    await store.update((data) => {
      const saved = data.connections.find((c) => c.id === id);
      if (saved?.key?.clientId === key.clientId) {
        Object.assign(saved, tokenFields(tokens, requestedAt));
      }
    });
    this.options.log?.('portal sign-in renewed');
    return tokens.accessToken;
  }

  /**
   * Asks the portal to let Boshi stay signed in, with a key of its own. Not every portal allows
   * it; then the sign-in lasts as long as its first token, about an hour.
   */
  private async staySignedIn(
    endpoints: Endpoints,
    clientId: string,
    first: PortalTokens,
  ): Promise<{ key: PortalKey; tokens: PortalTokens } | undefined> {
    try {
      const key = await registerKey(
        endpoints,
        { clientId, accessToken: first.accessToken },
        this.fetchFn,
      );
      const tokens = await renewTokens(endpoints, key, first.patientId, this.now(), this.fetchFn);
      this.options.log?.('portal: stays signed in');
      return { key, tokens };
    } catch (err) {
      if (err instanceof PortalError) {
        this.options.log?.(`portal: does not stay signed in, ${err.reason}`);
        return undefined;
      }
      throw err;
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
    const { store } = this.options;
    const { fhirUrl } = signIn;
    const clientId = this.clientIdFor(fhirUrl);
    if (!code || !store || !clientId) {
      const known = portalError && /^[a-z_]{1,40}$/.test(portalError) ? portalError : 'no code';
      throw new PortalError(`authorize: ${known}`);
    }

    const endpoints = await discover(fhirUrl, clientId, this.fetchFn);
    const requestedAt = this.now();
    const first = await exchangeCode(
      endpoints,
      { clientId, redirectUri: this.redirectUri, code, verifier: signIn.verifier },
      this.fetchFn,
    );
    const skipKey = this.withoutKey.delete(fhirUrl);
    const staying = skipKey ? undefined : await this.staySignedIn(endpoints, clientId, first);
    const tokens = staying?.tokens ?? first;
    let name: string | undefined;
    try {
      name = patientName(await readPortalPatient(fhirUrl, tokens, this.fetchFn));
    } catch (err) {
      // The first token may be used up by asking. Signing in once more, without asking, works.
      if (!staying && !skipKey) {
        this.withoutKey.add(fhirUrl);
      }
      throw err;
    }

    let result: CallbackResult = 'connected';
    let id = '';
    await store.update((data) => {
      const sameHousehold = data.connections.filter(
        (c) => c.householdId === signIn.householdId && c.fhirUrl === fhirUrl,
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
      if (earlier) {
        rememberKind(data, earlier);
      }
      data.connections = data.connections.filter((c) => c !== earlier);
      data.connections.push({
        id,
        householdId: signIn.householdId,
        memberId: signIn.memberId,
        fhirUrl,
        ...(signIn.portalName ? { portalName: signIn.portalName } : {}),
        portalPatientId: tokens.patientId,
        ...(name ? { portalPatientName: name } : {}),
        ...tokenFields(tokens, requestedAt),
        ...(staying ? { key: staying.key } : {}),
        ...(earlier?.nightly === false ? { nightly: false as const } : {}),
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

  /** Households whose connector login an admin has checked since the service started. */
  private readonly prepared = new Set<string>();

  /**
   * The connector's limited login, working. Only an admin's rights can make it (or bring its limits
   * up to date after an update), so anyone else uses the one already there.
   */
  private async connectorLogin(token: string, caller: Caller): Promise<string> {
    const { householdId } = caller;
    const login = caller.onlyMemberId
      ? await this.logins?.signIn(householdId)
      : await this.logins?.ensure(token, householdId);
    if (!login) {
      throw new ConnectorError(
        409,
        'not_prepared',
        'Patient portals aren’t ready for your household yet. Ask a household admin to open Boshi once, then try again.',
      );
    }
    return login;
  }

  /**
   * Makes the household's connector login as soon as an admin is around, so that others can connect
   * their own portals later. Not being able to is no reason to show nothing: connecting tries again.
   */
  private async prepareLogin(token: string, householdId: string): Promise<void> {
    const { store, epicTestClientId, epicClientId } = this.options;
    // Once after each start, which also covers an update that changed the login's limits.
    if (!store || !(epicTestClientId ?? epicClientId) || this.prepared.has(householdId)) {
      return;
    }
    try {
      await this.logins?.ensure(token, householdId);
      this.prepared.add(householdId);
    } catch {
      this.options.log?.('connector login: could not be made yet');
    }
  }

  /** Checks the caller's own Medplum token: a person in a household. */
  private async authorize(token: string): Promise<Caller> {
    const me = token ? await this.options.medplum.me(token) : undefined;
    if (!me) {
      throw new ConnectorError(401, 'unauthorized', 'Please sign in again.');
    }
    const isPerson = me.userRef.startsWith('User/') && !me.superAdminProject;
    if (isPerson && me.admin) {
      return { householdId: me.projectId };
    }
    if (isPerson && me.memberId) {
      return { householdId: me.projectId, onlyMemberId: me.memberId };
    }
    throw new ConnectorError(
      403,
      'forbidden',
      'Only a household admin can manage patient portals.',
    );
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

const nameOf = ({ fhirUrl, portalName }: Connection) =>
  fhirUrl === EPIC_SANDBOX_FHIR_URL
    ? 'Epic test portal'
    : (portalName ?? new URL(fhirUrl).hostname);

/** Connections from before `approvedAt` was kept: records only ever came in when an admin chose it. */
const isApproved = (c: Connection) => !!(c.approvedAt ?? c.lastSync);

const kindOf = (fhirUrl: string): RecordKind =>
  fhirUrl === EPIC_SANDBOX_FHIR_URL ? 'test' : 'real';

/** Notes which kind of portal records a member has, once an admin has chosen to bring them in. */
function rememberKind(data: StoreData, connection: Connection): void {
  if (isApproved(connection)) {
    data.recordKinds = {
      [connection.memberId]: kindOf(connection.fhirUrl),
      ...data.recordKinds,
    };
  }
}

/** Made-up records must never end up among someone's real ones, or the other way round. */
function refuseMixing(data: Readonly<StoreData>, memberId: string, fhirUrl: string): void {
  // Connections from before the kinds were kept say it themselves.
  const approved = data.connections.find((c) => c.memberId === memberId && isApproved(c));
  const kind = data.recordKinds?.[memberId] ?? (approved && kindOf(approved.fhirUrl));
  if (kind && kind !== kindOf(fhirUrl)) {
    throw new ConnectorError(
      409,
      'mixed_records',
      kind === 'test'
        ? 'This family member has made-up records from the test portal, so a real portal can’t be connected to them. Choose someone else, or add a new family member.'
        : 'This family member has real records from a portal, so the test portal can’t be connected to them. Choose a made-up family member.',
    );
  }
}

const tokenFields = (tokens: PortalTokens, requestedAt: number) => ({
  ...(tokens.scope ? { scope: tokens.scope } : {}),
  accessToken: tokens.accessToken,
  accessTokenExpiresAt: new Date(requestedAt + tokens.expiresInSeconds * 1000).toISOString(),
  ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
});

function summarize(c: Connection, sync: SyncState | undefined): ConnectionSummary {
  return {
    id: c.id,
    memberId: c.memberId,
    portalName: nameOf(c),
    sandbox: c.fhirUrl === EPIC_SANDBOX_FHIR_URL,
    ...(c.portalPatientName ? { patientName: c.portalPatientName } : {}),
    connectedAt: c.connectedAt,
    signInEndsAt: c.accessTokenExpiresAt,
    staysSignedIn: !!c.key,
    ...(c.signInEnded ? { signInEnded: true } : {}),
    nightly: c.nightly !== false,
    approved: isApproved(c),
    ...(sync?.progress ? { syncing: sync.progress } : {}),
    ...(c.lastSync ? { lastSync: c.lastSync } : {}),
    ...(sync && !sync.progress ? { syncFailed: true } : {}),
  };
}
