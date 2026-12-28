import { parseCounts } from '@boshi/usage';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  AccountsError,
  authorizeCaller,
  createInvite,
  listLogins,
  parseInviteRequest,
  resendInvite,
  resetPassword,
  type Context,
} from './accounts.ts';
import { deleteHousehold, parseHouseholdName } from './delete-household.ts';
import { cancelHandOver, handOverStatus, parseHandOver, startHandOver } from './hand-over.ts';
import { createHouseholdFor, parseHouseholdForOther } from './household-for-other.ts';
import { authorizeSelf, myHouseholds, runsServer, syncMyDetails } from './linked.ts';
import { changeMyEmail, changeTheirEmail, parseEmail, parseEmailChange } from './login-email.ts';
import { MedplumError } from './medplum.ts';
import { createHousehold, parseNewHousehold } from './new-household.ts';
import { RateLimiter } from './rate-limit.ts';
import type { UpdateCheck } from './updates.ts';
import type { Usage } from './usage.ts';

export const BASE_PATH = '/api/accounts';
const MAX_BODY_BYTES = 16 * 1024;

export interface ServerOptions extends Context {
  usage: Usage;
  updates: UpdateCheck;
  /** Every request, per client address (keeps bad-token guessing slow). */
  requestLimiter?: RateLimiter;
  /** Links and invites, per admin. */
  writeLimiter?: RateLimiter;
  /** One line per request: method, route, status, time. Never headers, bodies or IDs. */
  log?: (line: string) => void;
}

type Handler = (
  ctx: ServerOptions,
  req: IncomingMessage,
  params: Record<string, string>,
) => Promise<{ status: number; body: unknown }>;

interface Route {
  method: 'GET' | 'POST';
  pattern: RegExp;
  name: string;
  /** Counts against the per-admin write limit. */
  write: boolean;
  handler: Handler;
}

/**
 * The accounts API. Every route but /health needs the caller's own Medplum access token
 * (`Authorization: Bearer …`). Routes under /me are for anyone signed in to a household, about
 * themselves only (see authorizeSelf); the rest are for household admins (see authorizeCaller).
 */
const routes: Route[] = [
  {
    // For the backup service, which asks with the person's own token.
    method: 'GET',
    pattern: /^\/me\/server$/,
    name: 'GET /me/server',
    write: false,
    handler: async (ctx, req) => {
      const self = await authorizeSelf(ctx.api, bearerToken(req));
      return { status: 200, body: { runsServer: await runsServer(ctx, self) } };
    },
  },
  {
    method: 'POST',
    pattern: /^\/me\/households$/,
    name: 'POST /me/households',
    write: false,
    handler: async (ctx, req) => {
      const self = await authorizeSelf(ctx.api, bearerToken(req));
      return { status: 200, body: await myHouseholds(ctx, self) };
    },
  },
  {
    // Another household on this server, with the person as its admin and first member.
    method: 'POST',
    pattern: /^\/me\/households\/new$/,
    name: 'POST /me/households/new',
    write: true,
    handler: async (ctx, req) => {
      const self = await authorizeSelf(ctx.api, bearerToken(req));
      const input = parseNewHousehold(await readJsonBody(req));
      return { status: 200, body: await createHousehold(ctx, self, input) };
    },
  },
  {
    // A household for someone else, who gets a link. Only for whoever runs the server.
    method: 'POST',
    pattern: /^\/me\/households\/for-other$/,
    name: 'POST /me/households/for-other',
    write: true,
    handler: async (ctx, req) => {
      const self = await authorizeSelf(ctx.api, bearerToken(req));
      const input = parseHouseholdForOther(await readJsonBody(req));
      return { status: 200, body: await createHouseholdFor(ctx, self, input) };
    },
  },
  {
    method: 'GET',
    pattern: /^\/household\/hand-over$/,
    name: 'GET /household/hand-over',
    write: false,
    handler: async (ctx, req) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      return { status: 200, body: await handOverStatus(ctx, caller) };
    },
  },
  {
    method: 'POST',
    pattern: /^\/household\/hand-over$/,
    name: 'POST /household/hand-over',
    write: true,
    handler: async (ctx, req) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      const input = parseHandOver(await readJsonBody(req));
      return { status: 200, body: await startHandOver(ctx, caller, input) };
    },
  },
  {
    method: 'POST',
    pattern: /^\/household\/hand-over\/cancel$/,
    name: 'POST /household/hand-over/cancel',
    write: true,
    handler: async (ctx, req) => {
      await cancelHandOver(ctx, await authorizeCaller(ctx.api, bearerToken(req)));
      return { status: 200, body: { ok: true } };
    },
  },
  {
    // Everything in the household, for good.
    method: 'POST',
    pattern: /^\/household\/delete$/,
    name: 'POST /household/delete',
    write: true,
    handler: async (ctx, req) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      const name = parseHouseholdName(await readJsonBody(req));
      return { status: 200, body: await deleteHousehold(ctx, caller, name) };
    },
  },
  {
    // The email address the person signs in with. A write, so guessing the password is slow.
    method: 'POST',
    pattern: /^\/me\/email$/,
    name: 'POST /me/email',
    write: true,
    handler: async (ctx, req) => {
      const self = await authorizeSelf(ctx.api, bearerToken(req));
      const input = parseEmailChange(await readJsonBody(req));
      return { status: 200, body: await changeMyEmail(ctx, self, input) };
    },
  },
  {
    method: 'POST',
    pattern: /^\/me\/details-sync$/,
    name: 'POST /me/details-sync',
    write: true,
    handler: async (ctx, req) => {
      const self = await authorizeSelf(ctx.api, bearerToken(req));
      return { status: 200, body: await syncMyDetails(ctx, self) };
    },
  },
  {
    // Counts from anyone's browser in the household, for its daily summary (ADR-021).
    method: 'POST',
    pattern: /^\/usage$/,
    name: 'POST /usage',
    write: false,
    handler: async (ctx, req) => {
      const self = await authorizeSelf(ctx.api, bearerToken(req));
      const counts = parseCounts(await readJsonBody(req));
      if (!counts) {
        throw new AccountsError(400, 'bad_request', 'Those counts are not on the list.');
      }
      await ctx.usage.count(self.householdId, counts);
      return { status: 200, body: { ok: true } };
    },
  },
  {
    method: 'GET',
    pattern: /^\/usage$/,
    name: 'GET /usage',
    write: false,
    handler: async (ctx, req) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      return { status: 200, body: await ctx.usage.status(caller.householdId) };
    },
  },
  {
    // Whether there is a newer Boshi, from the last look. Never asks GitHub itself.
    method: 'GET',
    pattern: /^\/updates$/,
    name: 'GET /updates',
    write: false,
    handler: async (ctx, req) => {
      await authorizeCaller(ctx.api, bearerToken(req));
      return { status: 200, body: await ctx.updates.status() };
    },
  },
  {
    // Check for updates, in Settings.
    method: 'POST',
    pattern: /^\/updates\/check$/,
    name: 'POST /updates/check',
    write: true,
    handler: async (ctx, req) => {
      await authorizeCaller(ctx.api, bearerToken(req));
      return { status: 200, body: await ctx.updates.checkNow() };
    },
  },
  {
    method: 'GET',
    pattern: /^\/memberships$/,
    name: 'GET /memberships',
    write: false,
    handler: async (ctx, req) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      return { status: 200, body: { logins: await listLogins(ctx, caller) } };
    },
  },
  {
    method: 'POST',
    pattern: /^\/invites$/,
    name: 'POST /invites',
    write: true,
    handler: async (ctx, req) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      const input = parseInviteRequest(await readJsonBody(req));
      return { status: 200, body: await createInvite(ctx, caller, input) };
    },
  },
  {
    method: 'POST',
    pattern: /^\/memberships\/(?<id>[^/]+)\/invite$/,
    name: 'POST /memberships/:id/invite',
    write: true,
    handler: async (ctx, req, params) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      return { status: 200, body: { link: await resendInvite(ctx, caller, params.id ?? '') } };
    },
  },
  {
    // The email address someone else in the household signs in with.
    method: 'POST',
    pattern: /^\/memberships\/(?<id>[^/]+)\/email$/,
    name: 'POST /memberships/:id/email',
    write: true,
    handler: async (ctx, req, params) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      const email = parseEmail(await readJsonBody(req));
      return { status: 200, body: await changeTheirEmail(ctx, caller, params.id ?? '', email) };
    },
  },
  {
    method: 'POST',
    pattern: /^\/memberships\/(?<id>[^/]+)\/password-reset$/,
    name: 'POST /memberships/:id/password-reset',
    write: true,
    handler: async (ctx, req, params) => {
      const caller = await authorizeCaller(ctx.api, bearerToken(req));
      return { status: 200, body: { link: await resetPassword(ctx, caller, params.id ?? '') } };
    },
  },
];

export function createAccountsServer(options: ServerOptions): Server {
  const requestLimiter =
    options.requestLimiter ?? new RateLimiter({ limit: 120, windowMs: 60_000 });
  const writeLimiter = options.writeLimiter ?? new RateLimiter({ limit: 30, windowMs: 600_000 });
  const log = options.log ?? (() => undefined);

  return createServer((req, res) => {
    const started = Date.now();
    let routeName = `${req.method ?? '?'} (no route)`;
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!url.pathname.startsWith(`${BASE_PATH}/`)) {
        send(res, 404, { error: 'not_found', message: 'Not found.' });
        return;
      }
      const path = url.pathname.slice(BASE_PATH.length);
      if (req.method === 'GET' && path === '/health') {
        routeName = 'GET /health';
        send(res, 200, { ok: true });
        return;
      }
      if (!requestLimiter.take(req.socket.remoteAddress ?? 'unknown')) {
        send(res, 429, tooMany());
        return;
      }
      const match = findRoute(req.method ?? '', path);
      if (!match) {
        send(res, 404, { error: 'not_found', message: 'Not found.' });
        return;
      }
      routeName = match.route.name;
      // Writes are limited per token; it is checked with Medplum straight after.
      if (match.route.write && !writeLimiter.take(bearerToken(req) || 'none')) {
        send(res, 429, tooMany());
        return;
      }
      try {
        const result = await match.route.handler(options, req, match.params);
        send(res, result.status, result.body);
      } catch (err) {
        if (err instanceof AccountsError) {
          send(res, err.status, { error: err.code, message: err.message });
        } else if (err instanceof MedplumError) {
          send(res, 502, {
            error: 'medplum_error',
            message: 'The health record server had a problem. Please try again.',
          });
        } else {
          send(res, 500, { error: 'internal', message: 'Something went wrong. Please try again.' });
        }
      }
    })().finally(() => {
      log(`${routeName} ${String(res.statusCode)} ${String(Date.now() - started)}ms`);
    });
  });
}

function findRoute(
  method: string,
  path: string,
): { route: Route; params: Record<string, string> } | undefined {
  for (const route of routes) {
    const m = route.method === method ? route.pattern.exec(path) : null;
    if (m) {
      return { route, params: { ...m.groups } };
    }
  }
  return undefined;
}

function bearerToken(req: IncomingMessage): string {
  const header = req.headers.authorization ?? '';
  return /^Bearer (\S+)$/i.exec(header)?.[1] ?? '';
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    throw new AccountsError(415, 'unsupported_media_type', 'Send JSON.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new AccountsError(413, 'too_large', 'That request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new AccountsError(400, 'bad_request', 'Send valid JSON.');
  }
}

function tooMany() {
  return { error: 'rate_limited', message: 'Too many requests. Please wait a few minutes.' };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    return;
  }
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    // Responses can hold one-time links: never store them.
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}
