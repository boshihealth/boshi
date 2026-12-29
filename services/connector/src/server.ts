import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import {
  ConnectorError,
  SIGN_IN_MINUTES,
  type Connections,
  type PortalChoice,
} from './connections.ts';
import { MedplumError } from './medplum.ts';

export const BASE_PATH = '/api/connector';
const CALLBACK_PATH = `${BASE_PATH}/callback`;
const COOKIE = 'boshi_portal_sign_in';
const MAX_BODY_BYTES = 4 * 1024;
/** Requests a minute, for the whole server: the web service passes every device's on. */
const REQUESTS_PER_MINUTE = 300;

export interface ServerOptions {
  connections: Connections;
  webOrigin: string;
  requestsPerMinute?: number;
  log?: (line: string) => void;
}

interface Reply {
  route: string;
  status: number;
  body?: unknown;
  headers?: OutgoingHttpHeaders;
}

export function createConnectorServer(options: ServerOptions): Server {
  const log = options.log ?? (() => undefined);
  const allow = perMinute(options.requestsPerMinute ?? REQUESTS_PER_MINUTE);
  return createServer((req, res) => {
    const started = Date.now();
    void handle(options, req, allow)
      .catch((err: unknown): Reply => ({ route: 'error', ...errorReply(err) }))
      .then((reply) => {
        send(res, reply);
        // The route's name only: the callback's query holds a one-time code.
        log(
          `${req.method ?? '?'} ${reply.route} ${String(reply.status)} ${String(Date.now() - started)}ms`,
        );
      });
  });
}

async function handle(
  { connections, webOrigin }: ServerOptions,
  req: IncomingMessage,
  allow: () => boolean,
): Promise<Reply> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.startsWith(`${BASE_PATH}/`) ? url.pathname.slice(BASE_PATH.length) : '';
  if (req.method === 'GET' && path === '/health') {
    return { route: '/health', status: 200, body: { ok: true } };
  }
  if (!allow()) {
    throw new ConnectorError(429, 'rate_limited', 'Too many requests. Please wait a few minutes.');
  }
  if (req.method === 'GET' && path === '/connections') {
    return { route: path, status: 200, body: await connections.list(bearerToken(req)) };
  }
  if (req.method === 'GET' && path === '/portals') {
    const typed = (url.searchParams.get('search') ?? '').slice(0, 100);
    return {
      route: path,
      status: 200,
      body: { portals: await connections.searchPortals(bearerToken(req), typed) },
    };
  }
  if (req.method === 'POST' && path === '/connections') {
    // The portal sends the person back to webOrigin, and only the browser that started there has
    // the cookie to finish with.
    if (hostnameOf(req) !== new URL(webOrigin).hostname) {
      throw new ConnectorError(
        409,
        'other_address',
        `Patient portals can only be connected at ${webOrigin}. Open Boshi there and try again.`,
      );
    }
    const choice = portalChoice(await readJsonBody(req));
    const { url: signInUrl, browser } = await connections.start(bearerToken(req), choice);
    return {
      route: path,
      status: 200,
      body: { url: signInUrl },
      headers: { 'set-cookie': cookie(webOrigin, browser, SIGN_IN_MINUTES * 60) },
    };
  }
  if (req.method === 'DELETE' && path === '/household') {
    await connections.forgetHousehold(bearerToken(req));
    return { route: path, status: 200, body: { ok: true } };
  }
  const id = /^\/connections\/([A-Za-z0-9-]{1,64})$/.exec(path)?.[1];
  if (req.method === 'DELETE' && id) {
    await connections.disconnect(bearerToken(req), id);
    return { route: '/connections/:id', status: 200, body: { ok: true } };
  }
  const syncId = /^\/connections\/([A-Za-z0-9-]{1,64})\/sync$/.exec(path)?.[1];
  if (req.method === 'POST' && syncId) {
    await connections.sync(bearerToken(req), syncId);
    return { route: '/connections/:id/sync', status: 202, body: { ok: true } };
  }
  const nightlyId = /^\/connections\/([A-Za-z0-9-]{1,64})\/nightly$/.exec(path)?.[1];
  if (req.method === 'POST' && nightlyId) {
    const { on } = ((await readJsonBody(req)) ?? {}) as { on?: unknown };
    if (typeof on !== 'boolean') {
      throw new ConnectorError(400, 'bad_request', 'Say whether to turn it on or off.');
    }
    await connections.setNightly(bearerToken(req), nightlyId, on);
    return { route: '/connections/:id/nightly', status: 200, body: { ok: true } };
  }
  if (req.method === 'GET' && path === '/callback') {
    const result = await connections.finish(url.searchParams, readCookie(req));
    return {
      route: `${path} (${result})`,
      status: 303,
      headers: {
        location: `${webOrigin}/settings?portal=${result}`,
        'set-cookie': cookie(webOrigin, '', 0),
      },
    };
  }
  return {
    route: '(no route)',
    status: 404,
    body: { error: 'not_found', message: 'Not found.' },
  };
}

function portalChoice(body: unknown): PortalChoice {
  const given = (body ?? {}) as Record<string, unknown>;
  const id = (name: string) => {
    const value = given[name];
    return typeof value === 'string' && /^[A-Za-z0-9.-]{1,64}$/.test(value) ? value : undefined;
  };
  const connectionId = id('connectionId');
  if (connectionId) {
    return { connectionId };
  }
  const memberId = id('memberId');
  const portalId = id('portalId');
  if (!memberId || !portalId) {
    throw new ConnectorError(
      400,
      'bad_request',
      memberId ? 'Choose a hospital or clinic.' : 'Choose a family member.',
    );
  }
  return { memberId, portalId };
}

function errorReply(err: unknown): { status: number; body: unknown } {
  if (err instanceof ConnectorError) {
    return { status: err.status, body: { error: err.code, message: err.message } };
  }
  if (err instanceof MedplumError) {
    return {
      status: 502,
      body: {
        error: 'medplum_error',
        message: 'The health record server had a problem. Please try again.',
      },
    };
  }
  return {
    status: 500,
    body: { error: 'internal', message: 'Something went wrong. Please try again.' },
  };
}

/**
 * Lax, not Strict: the browser must send it when the portal's page sends the person back here.
 * Page scripts can't read it, and only the callback gets it.
 */
function cookie(webOrigin: string, value: string, maxAgeSeconds: number): string {
  const secure = webOrigin.startsWith('https:') ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=${CALLBACK_PATH}; Max-Age=${String(maxAgeSeconds)}; HttpOnly; SameSite=Lax${secure}`;
}

/** The name the browser reached Boshi by. The port can differ, as in development. */
function hostnameOf(req: IncomingMessage): string | undefined {
  try {
    return new URL(`http://${req.headers.host ?? ''}`).hostname;
  } catch {
    return undefined;
  }
}

function readCookie(req: IncomingMessage): string | undefined {
  return (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
}

const bearerToken = (req: IncomingMessage) =>
  /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    throw new ConnectorError(415, 'unsupported_media_type', 'Send JSON.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new ConnectorError(413, 'too_large', 'That request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new ConnectorError(400, 'bad_request', 'Send valid JSON.');
  }
}

function perMinute(limit: number): () => boolean {
  let start = 0;
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - start >= 60_000) {
      start = now;
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}

function send(res: ServerResponse, reply: Reply): void {
  res.writeHead(reply.status, {
    ...(reply.body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }),
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    ...reply.headers,
  });
  res.end(reply.body === undefined ? undefined : JSON.stringify(reply.body));
}
