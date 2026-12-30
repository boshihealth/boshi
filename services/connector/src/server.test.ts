import { AccessPolicyTags } from '@boshi/fhir-model';
import type { AccessPolicy } from '@medplum/fhirtypes';
import { createPublicKey, randomBytes, verify, type webcrypto } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EPIC_SANDBOX_FHIR_URL } from './config.ts';
import { Connections, type ConnectionList } from './connections.ts';
import { HealthSystems } from './health-systems.ts';
import { buildConnectorPolicy } from './household-login.ts';
import { Medplum } from './medplum.ts';
import { createConnectorServer } from './server.ts';
import { pkceChallenge } from './smart.ts';
import { Store } from './store.ts';

const WEB = 'http://localhost:8105';
const MEDPLUM = 'http://medplum.test/';
const PORTAL = 'https://portal.test/oauth2';
const HOSPITAL = 'https://hospital.test/api/FHIR/R4';

const json = (body: unknown, status = 200) => Response.json(body, { status });

/** Stands in for both Medplum and the portal, as one `fetch`. All names and values are made up. */
class FakeNetwork {
  /** Admin and member tokens, with the household each is for. */
  people: Record<string, { household: string; admin: boolean; user?: string; member?: string }> = {
    ann: { household: 'doe', admin: true },
    bob: { household: 'doe', admin: false },
    sam: { household: 'doe', admin: false, member: 'sam' },
    rae: { household: 'roe', admin: true },
    bot: { household: 'doe', admin: true, user: 'ClientApplication/x' },
  };
  members: Record<string, string> = { jane: 'doe', sam: 'doe', max: 'roe' };
  policies: AccessPolicy[] = [];
  /** Software logins by client ID. */
  clients = new Map<string, { household: string; secret: string; policy: string }>();
  /** The portal: what the next sign-in returns, and the PKCE challenge it was started with. */
  portalPatient = 'portal-1';
  challenge = '';
  tokenStatus = 200;
  refreshToken: string | undefined;
  portalDown = false;
  /** Whether the portal lets apps register a key, and what asking does to the first token. */
  register: 'yes' | 'no' | 'no, and the token is used up' = 'no';
  /** The registered key, until the person takes their permission back. */
  registered: webcrypto.JsonWebKey | undefined;
  usedUp = false;
  renewals = 0;
  /** Runs before each answer about records, e.g. to hold an import up. */
  onRecords: (() => Promise<void>) | undefined;

  readonly fetch: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = new URL(input instanceof Request ? input.url : input);
    const token = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';
    const body = typeof init?.body === 'string' ? init.body : '';
    if (url.href.startsWith(EPIC_SANDBOX_FHIR_URL) && url.searchParams.has('patient')) {
      await this.onRecords?.();
    }
    return url.href.startsWith(MEDPLUM)
      ? this.medplum(init?.method ?? 'GET', url, token, body)
      : this.portal(url, token, body);
  };

  private medplum(method: string, url: URL, token: string, body: string): Response {
    if (url.pathname === '/oauth2/token') {
      const form = new URLSearchParams(body);
      const id = form.get('client_id') ?? '';
      const ok = this.clients.get(id)?.secret === form.get('client_secret');
      return ok ? json({ access_token: `limited:${id}` }) : json({}, 400);
    }
    const person = this.people[token];
    const household = person?.household ?? this.clients.get(token.slice(8))?.household;
    if (!household) {
      return json({}, 401);
    }
    if (url.pathname === '/auth/me') {
      return json({
        project: { id: household },
        membership: {
          admin: person?.admin,
          user: { reference: person?.user ?? `User/${token}` },
          ...(person?.member && { profile: { reference: `Patient/${person.member}` } }),
        },
      });
    }
    const patient = /^\/fhir\/R4\/Patient\/(.+)$/.exec(url.pathname)?.[1];
    if (patient) {
      return this.members[patient] === household
        ? json({ resourceType: 'Patient', id: patient })
        : json({}, 404);
    }
    if (url.pathname.startsWith('/fhir/R4/AccessPolicy')) {
      if (method === 'GET') {
        expect(url.searchParams.get('_tag')).toBe(
          `${AccessPolicyTags.connector.system}|${AccessPolicyTags.connector.code}`,
        );
        return json({ entry: this.policies.map((resource) => ({ resource })) });
      }
      const policy = { ...(JSON.parse(body) as AccessPolicy), id: 'policy-1' };
      this.policies = [policy];
      return json(policy, method === 'POST' ? 201 : 200);
    }
    if (method === 'POST' && url.pathname === `/admin/projects/${household}/client`) {
      const id = `client-${String(this.clients.size + 1)}`;
      const policy = (JSON.parse(body) as { accessPolicy: { reference: string } }).accessPolicy;
      this.clients.set(id, { household, secret: `secret-${id}`, policy: policy.reference });
      return json({ id, secret: `secret-${id}` }, 201);
    }
    return json({}, 404);
  }

  /** The portal's answers about its registered keys: adding one, and signing in with it. */
  private keys(url: URL, token: string, body: string): Response | undefined {
    if (url.href === `${PORTAL}/register`) {
      this.usedUp = this.register !== 'no';
      if (this.register !== 'yes' || token !== 'portal-access') {
        return json({ error: 'unauthorized_client' }, 400);
      }
      const sent = JSON.parse(body) as {
        software_id: string;
        jwks: { keys: webcrypto.JsonWebKey[] };
      };
      expect(sent.software_id).toBe('boshi-at-epic');
      this.registered = sent.jwks.keys[0];
      // Only the public half may leave this server.
      expect(this.registered).not.toHaveProperty('d');
      return json({ client_id: 'key-1' }, 201);
    }
    const form = new URLSearchParams(body);
    if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
      return undefined;
    }
    const [head = '', claims = '', signature = ''] = (form.get('assertion') ?? '').split('.');
    const signed =
      this.registered &&
      verify(
        'sha384',
        Buffer.from(`${head}.${claims}`),
        createPublicKey({ key: this.registered, format: 'jwk' }),
        Buffer.from(signature, 'base64url'),
      );
    if (!signed) {
      return json({ error: 'invalid_grant' }, 400);
    }
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      iss: 'key-1',
      sub: 'key-1',
      aud: `${PORTAL}/token`,
    });
    this.renewals += 1;
    return json({
      access_token: `renewed-${String(this.renewals)}`,
      expires_in: 3600,
      patient: this.portalPatient,
    });
  }

  private portal(url: URL, token: string, body: string): Response {
    if (this.portalDown) {
      throw new TypeError('fetch failed');
    }
    const answer = this.keys(url, token, body);
    if (answer) {
      return answer;
    }
    const form = new URLSearchParams(body);
    const fhirUrl = [EPIC_SANDBOX_FHIR_URL, HOSPITAL].find((u) => url.href.startsWith(`${u}/`));
    if (fhirUrl && url.pathname.endsWith('/.well-known/smart-configuration')) {
      return json({
        authorization_endpoint: `${PORTAL}/authorize`,
        token_endpoint: `${PORTAL}/token`,
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.href === `${PORTAL}/token`) {
      if (
        this.tokenStatus !== 200 ||
        form.get('code') !== 'good-code' ||
        form.get('redirect_uri') !== `${WEB}/api/connector/callback` ||
        pkceChallenge(form.get('code_verifier') ?? '') !== this.challenge
      ) {
        return json({ error: 'invalid_grant', error_description: 'secret detail' }, 400);
      }
      this.usedUp = false;
      return json({
        access_token: 'portal-access',
        expires_in: 3600,
        patient: this.portalPatient,
        scope: 'patient/Patient.r',
        refresh_token: this.refreshToken,
      });
    }
    const valid = token.startsWith('renewed-') || (token === 'portal-access' && !this.usedUp);
    if (fhirUrl && url.pathname.includes('/Patient/') && valid) {
      return json({
        resourceType: 'Patient',
        id: this.portalPatient,
        name: [{ use: 'official', given: ['Pat'], family: 'Example' }],
      });
    }
    return json({}, 401);
  }
}

let dir: string;
let server: Server | undefined;
let network: FakeNetwork;
let store: Store;
let lines: string[];
let clock: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'boshi-connector-'));
  network = new FakeNetwork();
  store = await Store.open(dir, randomBytes(32));
  lines = [];
  clock = Date.parse('2026-01-01T00:00:00Z');
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server) {
      server.close(() => {
        resolve();
      });
    } else {
      resolve();
    }
  });
  server = undefined;
  // A background update may still be writing its last file.
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const healthSystems = new HealthSystems([
  {
    id: 'general',
    name: 'General Health',
    url: HOSPITAL,
    states: ['WA'],
    hospitals: ['St. Example’s Hospital'],
    cities: ['Springfield'],
  },
]);

/** Posts as a browser that reached Boshi by `host` would. `fetch` doesn't let anyone say that. */
const postAs = (host: string, url: string, headers: Record<string, string>, body: string) =>
  new Promise<Response>((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { ...headers, host } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const received = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          received.set(name, String(value));
        }
        resolve(
          new Response(Buffer.concat(chunks), { status: res.statusCode ?? 0, headers: received }),
        );
      });
    });
    req.on('error', reject);
    req.end(body);
  });

async function start(
  options: { clientId?: string; realClientId?: string; requestsPerMinute?: number } = {},
) {
  const log = (line: string) => lines.push(line);
  const connections = new Connections({
    medplum: new Medplum(MEDPLUM, network.fetch),
    webOrigin: WEB,
    epicTestClientId: 'clientId' in options ? options.clientId : 'boshi-at-epic',
    epicClientId: options.realClientId,
    healthSystems,
    store,
    fetch: network.fetch,
    now: () => clock,
    log,
    wait: () => Promise.resolve(),
  });
  server = createConnectorServer({ connections, webOrigin: WEB, log, ...options });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${String(port)}/api/connector${path}`, { redirect: 'manual', ...init });
  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  const list = async (token = 'ann') =>
    (await (await call('/connections', { headers: as(token) })).json()) as ConnectionList;
  const signInAt = (at: string, token: string, choice: object) =>
    postAs(
      new URL(at).host,
      `http://127.0.0.1:${String(port)}/api/connector/connections`,
      { ...as(token), 'content-type': 'application/json' },
      JSON.stringify(choice),
    );
  const connect = (memberId: string, token = 'ann', portalId = 'test', at = WEB) =>
    signInAt(at, token, { memberId, portalId });
  /** Starts a sign-in as the web app does; returns the portal's address and the browser's cookie. */
  const begin = async (memberId = 'jane', token = 'ann', portalId = 'test') => {
    const response = await connect(memberId, token, portalId);
    expect(response.status).toBe(200);
    const url = new URL(((await response.json()) as { url: string }).url);
    network.challenge = url.searchParams.get('code_challenge') ?? '';
    const setCookie = response.headers.get('set-cookie') ?? '';
    return {
      url,
      setCookie,
      cookie: setCookie.split(';')[0] ?? '',
      state: url.searchParams.get('state') ?? '',
    };
  };
  /** Comes back from the portal; returns the result the web app is told. */
  const back = async (query: Record<string, string>, cookie: string) => {
    const response = await call(`/callback?${new URLSearchParams(query).toString()}`, {
      headers: { cookie },
    });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe(`${WEB}/settings`);
    return location.searchParams.get('portal');
  };
  return { connections, call, as, list, signInAt, connect, begin, back };
}

describe('connecting a portal', () => {
  it('signs in, checks who was chosen, and shows no token', async () => {
    const app = await start();
    const { url, setCookie, cookie, state } = await app.begin();
    expect(url.origin + url.pathname).toBe(`${PORTAL}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'boshi-at-epic',
      redirect_uri: `${WEB}/api/connector/callback`,
      aud: EPIC_SANDBOX_FHIR_URL,
      code_challenge_method: 'S256',
      scope: 'openid fhirUser',
    });
    expect(setCookie).toContain('HttpOnly; SameSite=Lax');

    expect(await app.back({ state, code: 'good-code' }, cookie)).toBe('connected');
    const response = await app.call('/connections', { headers: app.as('ann') });
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      ready: true,
      testPortal: true,
      realPortals: false,
      connections: [
        {
          id: expect.any(String) as string,
          memberId: 'jane',
          portalName: 'Epic test portal',
          sandbox: true,
          patientName: 'Pat Example',
          connectedAt: '2026-01-01T00:00:00.000Z',
          signInEndsAt: '2026-01-01T01:00:00.000Z',
          staysSignedIn: false,
          nightly: true,
          approved: false,
        },
      ],
    });
    expect(text).not.toContain('portal-access');
    // The other household sees nothing of it.
    expect((await app.list('rae')).connections).toEqual([]);
    // Nor does the log hold codes, states, tokens or names.
    expect(lines.join('\n')).not.toMatch(
      new RegExp(`good-code|${state}|portal-access|secret|Pat |jane`),
    );
  });

  it('works once per sign-in, and only in the browser that started it', async () => {
    const app = await start();
    const { cookie, state } = await app.begin();
    const query = { state, code: 'good-code' };
    expect(await app.back(query, '')).toBe('expired');
    expect(await app.back(query, 'boshi_portal_sign_in=someone-else')).toBe('expired');
    expect((await app.list()).connections).toEqual([]);
    expect(await app.back(query, cookie)).toBe('connected');
    expect(await app.back(query, cookie)).toBe('expired');
  });

  it('gives up after ten minutes', async () => {
    const app = await start();
    const { cookie, state } = await app.begin();
    clock += 10 * 60_000;
    expect(await app.back({ state, code: 'good-code' }, cookie)).toBe('expired');
  });

  it('tells a cancelled sign-in from a failed one, and logs only the reason code', async () => {
    const app = await start();
    const first = await app.begin();
    expect(await app.back({ state: first.state, error: 'access_denied' }, first.cookie)).toBe(
      'cancelled',
    );
    network.tokenStatus = 400;
    const second = await app.begin();
    expect(await app.back({ state: second.state, code: 'good-code' }, second.cookie)).toBe(
      'failed',
    );
    expect(lines).toContain('portal sign-in failed: token: HTTP 400 invalid_grant');
    expect(lines.join()).not.toContain('secret detail');
  });

  it('replaces a member’s earlier sign-in, and won’t give one portal record to two members', async () => {
    const app = await start();
    for (const refreshToken of [undefined, 'portal-refresh']) {
      network.refreshToken = refreshToken;
      const { cookie, state } = await app.begin();
      expect(await app.back({ state, code: 'good-code' }, cookie)).toBe('connected');
    }
    const { connections } = await app.list();
    expect(connections).toHaveLength(1);

    const sam = await app.begin('sam');
    expect(await app.back({ state: sam.state, code: 'good-code' }, sam.cookie)).toBe(
      'other-member',
    );
    expect((await app.list()).connections).toEqual(connections);
  });

  it('disconnects only the caller’s own household’s connection', async () => {
    const app = await start();
    const { cookie, state } = await app.begin();
    await app.back({ state, code: 'good-code' }, cookie);
    const id = (await app.list()).connections[0]?.id ?? '';
    const remove = (token: string) =>
      app.call(`/connections/${id}`, { method: 'DELETE', headers: app.as(token) });
    expect((await remove('rae')).status).toBe(404);
    expect((await remove('bob')).status).toBe(403);
    expect((await remove('ann')).status).toBe(200);
    expect(store.read().connections).toEqual([]);
  });

  it('forgets a household that is being deleted, and no other', async () => {
    const app = await start();
    const { cookie, state } = await app.begin();
    await app.back({ state, code: 'good-code' }, cookie);
    const half = await app.begin('sam');
    const forget = (token: string) =>
      app.call('/household', { method: 'DELETE', headers: app.as(token) });
    expect((await forget('bob')).status).toBe(403);
    expect((await forget('rae')).status).toBe(200);
    expect(store.read().connections).toHaveLength(1);
    expect((await forget('ann')).status).toBe(200);
    expect(store.read().connections).toEqual([]);
    expect(store.read().logins).toEqual({});
    // A sign-in that was still open at the portal can't bring it back.
    network.portalPatient = 'portal-2';
    expect(await app.back({ state: half.state, code: 'good-code' }, half.cookie)).not.toBe(
      'connected',
    );
    expect(store.read().connections).toEqual([]);
  });
});

describe('bringing records in', () => {
  const connected = async () => {
    const app = await start();
    const { cookie, state } = await app.begin();
    await app.back({ state, code: 'good-code' }, cookie);
    const id = (await app.list()).connections[0]?.id ?? '';
    const sync = (token = 'ann') =>
      app.call(`/connections/${id}/sync`, { method: 'POST', headers: app.as(token) });
    return { app, sync };
  };

  it('runs on its own and says how it went, for that household’s admins only', async () => {
    const { app, sync } = await connected();
    expect((await sync('bob')).status).toBe(403);
    expect((await sync('rae')).status).toBe(404);
    expect((await sync()).status).toBe(202);
    await expect
      .poll(async () => (await app.list()).connections[0]?.lastSync)
      .toMatchObject({ added: 0, problems: [], signInEnded: true });
    expect((await app.list()).connections[0]).not.toHaveProperty('syncing');
    expect(lines.join('\n')).toContain('records in: 0 added');
    expect(lines.join('\n')).not.toMatch(/portal-access|Pat |jane/);
  });

  const signInAgain = async (app: Awaited<ReturnType<typeof start>>) => {
    const { cookie, state } = await app.begin();
    return app.back({ state, code: 'good-code' }, cookie);
  };
  const lastSync = async (app: Awaited<ReturnType<typeof start>>) =>
    (await app.list()).connections[0]?.lastSync?.at;

  it('comes in by itself after later sign-ins, once an admin has chosen it', async () => {
    const { app, sync } = await connected();
    expect(await signInAgain(app)).toBe('connected');
    expect((await app.list()).connections[0]).toMatchObject({ approved: false });
    expect(lines.join('\n')).not.toContain('records in');

    await sync();
    await expect.poll(() => lastSync(app)).toBe('2026-01-01T00:00:00.000Z');
    clock += 2 * 60 * 60_000;
    expect(await signInAgain(app)).toBe('updating');
    await expect.poll(() => lastSync(app)).toBe('2026-01-01T02:00:00.000Z');
  });

  it('asks again when someone else is chosen in the portal', async () => {
    const { app, sync } = await connected();
    await sync();
    await expect.poll(() => lastSync(app)).toBeDefined();
    network.portalPatient = 'portal-2';
    expect(await signInAgain(app)).toBe('connected');
    const [connection] = (await app.list()).connections;
    expect(connection).toMatchObject({ approved: false });
    expect(connection).not.toHaveProperty('lastSync');
    expect(connection).not.toHaveProperty('syncing');
  });

  it('starts over with the new sign-in when one comes back during an import', async () => {
    const { app, sync } = await connected();
    let active = 0;
    let most = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    network.onRecords = async () => {
      active += 1;
      most = Math.max(most, active);
      await held;
      active -= 1;
    };
    await sync();
    await expect.poll(() => active).toBeGreaterThan(0);
    const during = active;
    expect(await signInAgain(app)).toBe('updating');
    expect(active).toBe(during);
    release();
    await expect.poll(() => lastSync(app)).toBeDefined();
    expect(lines.filter((l) => l.startsWith('records in:'))).toHaveLength(1);
    expect(most).toBe(during);
  });

  it('asks for a new sign-in once the old one has ended', async () => {
    const { sync } = await connected();
    clock += 60 * 60_000;
    const response = await sync();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'sign_in_again' });
  });
});

describe('staying signed in', () => {
  const signIn = async (app: Awaited<ReturnType<typeof start>>) => {
    const { cookie, state } = await app.begin();
    return app.back({ state, code: 'good-code' }, cookie);
  };
  const syncFirst = async (app: Awaited<ReturnType<typeof start>>) => {
    const id = (await app.list()).connections[0]?.id ?? '';
    return app.call(`/connections/${id}/sync`, { method: 'POST', headers: app.as('ann') });
  };

  it('registers a key, and brings records in later without a new sign-in', async () => {
    network.register = 'yes';
    const app = await start();
    expect(await signIn(app)).toBe('connected');
    const [connection] = (await app.list()).connections;
    expect(connection).toMatchObject({ staysSignedIn: true });
    expect(JSON.stringify(connection)).not.toMatch(/PRIVATE|renewed|key-1/);
    expect(lines).toContain('portal: stays signed in');

    clock += 5 * 60 * 60_000;
    expect((await syncFirst(app)).status).toBe(202);
    await expect
      .poll(async () => (await app.list()).connections[0]?.lastSync?.at)
      .toBe('2026-01-01T05:00:00.000Z');
    expect(network.renewals).toBe(2);
    expect((await app.list()).connections[0]?.signInEndsAt).toBe('2026-01-01T06:00:00.000Z');

    // Taken back on the portal: this try stops, and from then on Boshi asks for a new sign-in.
    network.registered = undefined;
    clock += 5 * 60 * 60_000;
    await syncFirst(app);
    await expect
      .poll(async () => (await app.list()).connections[0])
      .toMatchObject({ staysSignedIn: false, syncFailed: true });
    expect((await syncFirst(app)).status).toBe(409);
    expect(lines.join('\n')).not.toMatch(/PRIVATE|renewed-|key-1/);
  });

  it('keeps the key when the portal only has a problem', async () => {
    network.register = 'yes';
    const app = await start();
    await signIn(app);
    clock += 5 * 60 * 60_000;
    network.portalDown = true;
    await syncFirst(app);
    await expect
      .poll(async () => (await app.list()).connections[0])
      .toMatchObject({ staysSignedIn: true, syncFailed: true });
  });

  it('signs in for an hour when the portal won’t take a key', async () => {
    const app = await start();
    expect(await signIn(app)).toBe('connected');
    expect((await app.list()).connections[0]).toMatchObject({ staysSignedIn: false });
    expect(lines).toContain(
      'portal: does not stay signed in, register: HTTP 400 unauthorized_client',
    );
  });

  it('works the second time when asking used the first sign-in up', async () => {
    network.register = 'no, and the token is used up';
    const app = await start();
    expect(await signIn(app)).toBe('failed');
    expect(await signIn(app)).toBe('connected');
  });
});

describe('nightly updates', () => {
  const HOUR = 60 * 60_000;
  /** After every connection's own time that night. */
  const NIGHT = Date.parse('2026-01-02T10:00:00Z');

  /** A connection that stays signed in and was updated in the afternoon before. */
  async function connected() {
    clock = Date.parse('2026-01-01T15:00:00Z');
    network.register = 'yes';
    const app = await start();
    const signIn = async () => {
      const { cookie, state } = await app.begin();
      return app.back({ state, code: 'good-code' }, cookie);
    };
    await signIn();
    const connection = async () => (await app.list()).connections[0];
    const id = (await connection())?.id ?? '';
    await app.call(`/connections/${id}/sync`, { method: 'POST', headers: app.as('ann') });
    await expect.poll(async () => (await connection())?.lastSync?.at).toBeDefined();
    /** Looks for what is due, and waits until nothing is coming in any more. */
    const look = async () => {
      await app.connections.updateDue();
      await expect.poll(async () => (await connection())?.syncing).toBeUndefined();
    };
    const turn = (on: unknown, token = 'ann') =>
      app.call(`/connections/${id}/nightly`, {
        method: 'POST',
        headers: { ...app.as(token), 'content-type': 'application/json' },
        body: JSON.stringify({ on }),
      });
    const tries = () => lines.filter((l) => l.startsWith('nightly update: try'));
    return { app, id, signIn, connection, look, turn, tries };
  }

  it('brings records in once a night, with nobody signed in', async () => {
    const { connection, look, tries } = await connected();
    clock = Date.parse('2026-01-02T07:59:00Z');
    await look();
    expect(tries()).toEqual([]);
    clock = NIGHT;
    await look();
    expect((await connection())?.lastSync?.at).toBe('2026-01-02T10:00:00.000Z');
    clock += 12 * HOUR;
    await look();
    expect(tries()).toEqual(['nightly update: try 1 of 3']);
    clock = NIGHT + 24 * HOUR;
    await look();
    expect(tries()).toHaveLength(2);
    expect(lines.join('\n')).not.toMatch(/PRIVATE|renewed-|key-1|Pat |jane/);
  });

  it('catches up when the server was off for the night, also after a restart', async () => {
    const { tries } = await connected();
    clock = NIGHT + 5 * HOUR;
    // Another process with the same saved connections, as after a restart.
    server?.close();
    const again = await start();
    await again.connections.updateDue();
    expect(tries()).toHaveLength(1);
    await expect
      .poll(async () => (await again.list()).connections[0]?.lastSync?.at)
      .toBe('2026-01-02T15:00:00.000Z');
  });

  it('tries an unreachable portal three times, an hour apart, then the next night', async () => {
    const { connection, look, tries } = await connected();
    network.portalDown = true;
    clock = NIGHT;
    for (const minutes of [0, 30, 30, 30, 30, 60, 300]) {
      clock += minutes * 60_000;
      await look();
    }
    expect(tries()).toHaveLength(3);
    expect(await connection()).toMatchObject({ staysSignedIn: true, syncFailed: true });
    network.portalDown = false;
    clock = NIGHT + 24 * HOUR;
    await look();
    expect(tries()).toHaveLength(4);
    expect(await connection()).not.toHaveProperty('syncFailed');
  });

  it('tries again when the portal stopped answering halfway', async () => {
    const { connection, look, tries } = await connected();
    network.onRecords = () => {
      network.portalDown = true;
      return Promise.resolve();
    };
    clock = NIGHT;
    await look();
    expect((await connection())?.lastSync?.problems).toContainEqual({
      type: 'Coverage',
      reason: 'failed',
    });
    network.onRecords = undefined;
    network.portalDown = false;
    clock += HOUR;
    await look();
    clock += HOUR;
    await look();
    expect(tries()).toHaveLength(2);
    expect((await connection())?.lastSync?.problems).toEqual([]);
  });

  it('stops when the portal ended the sign-in, until someone signs in again', async () => {
    const { connection, look, signIn, tries } = await connected();
    network.registered = undefined;
    clock = NIGHT;
    await look();
    expect(await connection()).toMatchObject({ staysSignedIn: false, signInEnded: true });
    clock += 48 * HOUR;
    await look();
    expect(tries()).toHaveLength(1);

    expect(await signIn()).toBe('updating');
    expect(await connection()).toMatchObject({ staysSignedIn: true, nightly: true });
    expect(await connection()).not.toHaveProperty('signInEnded');
  });

  it('can be turned off by that household’s admins, and stays off after signing in again', async () => {
    const { app, id, connection, look, signIn, turn, tries } = await connected();
    expect((await turn(false, 'bob')).status).toBe(403);
    expect((await turn(false, 'rae')).status).toBe(404);
    expect((await turn('no')).status).toBe(400);
    expect((await turn(false)).status).toBe(200);
    expect(await signIn()).toBe('updating');
    await expect.poll(async () => (await connection())?.syncing).toBeUndefined();
    expect(await connection()).toMatchObject({ nightly: false });
    clock = NIGHT;
    await look();
    expect(tries()).toEqual([]);

    expect((await turn(true)).status).toBe(200);
    await look();
    expect(tries()).toHaveLength(1);
    await app.call(`/connections/${id}`, { method: 'DELETE', headers: app.as('ann') });
    expect((await turn(true)).status).toBe(404);
  });

  it('leaves alone what isn’t approved, can’t stay signed in, or is updating already', async () => {
    const { app, id, connection, look, tries } = await connected();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    network.onRecords = () => held;
    clock = NIGHT;
    await app.call(`/connections/${id}/sync`, { method: 'POST', headers: app.as('ann') });
    await app.connections.updateDue();
    release();
    await expect.poll(async () => (await connection())?.syncing).toBeUndefined();
    expect(tries()).toEqual([]);

    clock += 24 * HOUR;
    await store.update((data) => {
      data.connections.forEach((c) => {
        delete c.approvedAt;
        delete c.lastSync;
      });
    });
    await look();
    await store.update((data) => {
      data.connections.forEach((c) => {
        c.approvedAt = '2026-01-01T00:00:00Z';
        delete c.key;
      });
    });
    await look();
    expect(tries()).toEqual([]);
  });

  it('does nothing for a member who is gone, or without the connector’s own login', async () => {
    const { look, tries } = await connected();
    delete network.members.jane;
    clock = NIGHT;
    await look();
    await look();
    expect(lines.filter((l) => l.startsWith('nightly update'))).toEqual([
      'nightly update: skipped, the family member wasn’t found',
    ]);
    network.clients.clear();
    clock += 24 * HOUR;
    await look();
    expect(lines).toContain('nightly update: skipped, the connector login no longer works');
    expect(tries()).toEqual([]);
  });
});

describe('real portals', () => {
  it('finds a health system by hospital or city, for admins only', async () => {
    const app = await start();
    const search = (text: string, token = 'ann') =>
      app.call(`/portals?search=${encodeURIComponent(text)}`, { headers: app.as(token) });
    expect(await (await search('st examples')).json()).toEqual({
      portals: [
        { id: 'general', name: 'General Health', states: ['WA'], match: 'St. Example’s Hospital' },
      ],
    });
    expect((await search('general', 'bob')).status).toBe(403);
  });

  it('can’t be connected until the real client ID is set, or if it isn’t in the list', async () => {
    const app = await start();
    expect((await app.connect('jane', 'ann', 'general')).status).toBe(503);
    expect((await app.connect('jane', 'ann', 'unknown')).status).toBe(404);
  });

  it('signs in at the hospital’s own address with the real client ID, also the next time', async () => {
    const app = await start({ realClientId: 'boshi-for-real' });
    const { url, cookie, state } = await app.begin('jane', 'ann', 'general');
    expect(url.searchParams.get('client_id')).toBe('boshi-for-real');
    expect(url.searchParams.get('aud')).toBe(HOSPITAL);
    expect(await app.back({ state, code: 'good-code' }, cookie)).toBe('connected');
    const list = await app.list();
    expect(list.realPortals).toBe(true);
    expect(list.connections[0]).toMatchObject({ portalName: 'General Health', sandbox: false });

    const again = (token: string) =>
      app.signInAt(WEB, token, { connectionId: list.connections[0]?.id });
    const { url: address } = (await (await again('ann')).json()) as { url: string };
    expect(new URL(address).searchParams.get('aud')).toBe(HOSPITAL);
    expect((await again('rae')).status).toBe(404);
  });

  it('never mixes made-up and real records in one person, even after disconnecting', async () => {
    const app = await start({ realClientId: 'boshi-for-real' });
    const { cookie, state } = await app.begin();
    await app.back({ state, code: 'good-code' }, cookie);
    const id = (await app.list()).connections[0]?.id ?? '';
    // Nothing has come in yet, so a real portal is still fine.
    expect((await app.connect('jane', 'ann', 'general')).status).toBe(200);

    await app.call(`/connections/${id}/sync`, { method: 'POST', headers: app.as('ann') });
    expect((await app.connect('jane', 'ann', 'general')).status).toBe(409);
    await app.call(`/connections/${id}`, { method: 'DELETE', headers: app.as('ann') });
    expect((await app.connect('jane', 'ann', 'general')).status).toBe(409);
    expect((await app.connect('jane')).status).toBe(200);
    expect((await app.connect('sam', 'ann', 'general')).status).toBe(200);
  });
});

describe('who may connect', () => {
  it('only starts at the address the portal sends people back to', async () => {
    const app = await start();
    const response = await app.connect('jane', 'ann', 'test', 'http://192.168.1.20:8105');
    expect(response.status).toBe(409);
    expect(((await response.json()) as { message: string }).message).toContain(WEB);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('needs a signed-in admin, or someone with a record of their own', async () => {
    const app = await start();
    expect((await app.connect('jane', 'nobody')).status).toBe(401);
    expect((await app.connect('jane', 'bob')).status).toBe(403);
    expect((await app.connect('jane', 'bot')).status).toBe(403);
    expect((await app.call('/connections')).status).toBe(401);
    expect(network.clients.size).toBe(0);
  });

  it('lets someone who isn’t an admin connect their own record, and no one else’s', async () => {
    const app = await start();
    // Only an admin can make the connector's login.
    const early = await app.connect('sam', 'sam');
    expect(early.status).toBe(409);
    expect(((await early.json()) as { message: string }).message).toContain('admin');
    expect(network.clients.size).toBe(0);
    // An admin looking is enough to make it.
    await app.call('/connections', { headers: { authorization: 'Bearer ann' } });
    expect(network.clients.size).toBe(1);
    expect((await app.connect('jane', 'sam')).status).toBe(403);
    expect((await app.connect('sam', 'sam')).status).toBe(200);
  });

  it('shows and lets someone change only their own connections', async () => {
    const app = await start();
    const { cookie, state } = await app.begin();
    await app.back({ state, code: 'good-code' }, cookie);
    const janes = (await app.list()).connections[0]?.id ?? '';
    expect((await app.list('sam')).connections).toEqual([]);
    const sam = { authorization: 'Bearer sam' };
    const as = (path: string, method: string) => app.call(path, { method, headers: sam });
    expect((await as(`/connections/${janes}/sync`, 'POST')).status).toBe(404);
    expect((await as(`/connections/${janes}`, 'DELETE')).status).toBeLessThan(500);
    expect((await app.list()).connections).toHaveLength(1);
  });

  it('only connects members of the admin’s own household', async () => {
    const app = await start();
    expect((await app.connect('max')).status).toBe(404);
    expect((await app.connect('../../admin')).status).toBe(400);
  });

  it('says so when portals aren’t set up or don’t answer', async () => {
    network.portalDown = true;
    const app = await start();
    expect((await app.connect('jane')).status).toBe(502);
    await new Promise((resolve) => server?.close(resolve));
    const unset = await start({ clientId: '' });
    expect((await unset.list()).ready).toBe(false);
    expect((await unset.connect('jane')).status).toBe(503);
  });

  it('limits how often it is called', async () => {
    const app = await start({ requestsPerMinute: 1 });
    expect((await app.call('/connections')).status).toBe(401);
    expect((await app.call('/connections')).status).toBe(429);
    expect((await app.call('/health')).status).toBe(200);
  });
});

describe('the connector’s own login', () => {
  it('is made once per household, even when two sign-ins start together', async () => {
    const app = await start();
    await Promise.all([app.begin('jane'), app.begin('sam')]);
    await app.begin('max', 'rae');
    expect([...network.clients.values()].map((c) => [c.household, c.policy])).toEqual([
      ['doe', 'AccessPolicy/policy-1'],
      ['roe', 'AccessPolicy/policy-1'],
    ]);
  });

  it('is made again if someone removed it, and its limits are put back if changed', async () => {
    const app = await start();
    await app.begin();
    network.clients.clear();
    network.policies = [{ ...buildConnectorPolicy(), id: 'policy-1', resource: [] }];
    await app.begin();
    expect(network.clients.size).toBe(1);
    expect(network.policies[0]?.resource).toEqual(buildConnectorPolicy().resource);
  });

  it('can’t touch logins, policies or settings, delete anything, or change who members are', () => {
    const rules = buildConnectorPolicy().resource ?? [];
    const types = rules.map((r) => r.resourceType);
    for (const type of ['*', 'Project', 'ProjectMembership', 'AccessPolicy', 'User', 'Bot']) {
      expect(types).not.toContain(type);
    }
    expect(types).not.toContain('ClientApplication');
    expect(rules.every((r) => r.interaction && !r.interaction.includes('delete'))).toBe(true);
    expect(rules.find((r) => r.resourceType === 'Patient')?.interaction).not.toContain('update');
  });
});
