import { createReadStream } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { BackupError, type Backups } from './backups.ts';

export const BASE_PATH = '/api/backup';

export interface ServerOptions {
  backups: Backups;
  /** Where the finished backup is. */
  workDir: string;
  /** Requests a minute, from everyone together. */
  requestsPerMinute?: number;
  /** One line per request: method, route, status, time. Never tickets, tokens or passphrases. */
  log?: (line: string) => void;
}

/**
 * The backup API. Every route but /health and /download needs the caller's own Medplum access token
 * (`Authorization: Bearer …`); /download needs a ticket made with one.
 */
export function createBackupServer(options: ServerOptions): Server {
  const { log = () => undefined, requestsPerMinute = 300 } = options;
  const allowed = perMinute(requestsPerMinute);
  // Slow to guess the current passphrase through here.
  const passphraseAllowed = perMinute(5);
  return createServer((req, res) => {
    const started = Date.now();
    let route = 'other';
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname.startsWith(BASE_PATH) ? url.pathname.slice(BASE_PATH.length) : '';
      const wanted = `${req.method ?? ''} ${path}`;
      if (wanted === 'GET /health') {
        route = path;
        send(res, 200, { ok: true });
        return;
      }
      if (!allowed()) {
        throw new BackupError(429, 'rate_limited', 'Too many requests. Please wait a minute.');
      }
      const { backups } = options;
      switch (wanted) {
        case 'GET /status':
          route = path;
          send(res, 200, await backups.status(bearerToken(req)));
          return;
        case 'POST /start':
          route = path;
          send(res, 202, await backups.start(bearerToken(req)));
          return;
        case 'POST /suggestion':
          route = path;
          send(res, 200, { passphrase: await backups.suggestPassphrase(bearerToken(req)) });
          return;
        case 'POST /passphrase': {
          route = path;
          if (!passphraseAllowed()) {
            throw new BackupError(429, 'rate_limited', 'Too many tries. Please wait a minute.');
          }
          const { passphrase, current } = await readPassphrases(req);
          send(res, 200, await backups.setPassphrase(bearerToken(req), passphrase, current));
          return;
        }
        case 'POST /ticket': {
          route = path;
          const ticket = await backups.createTicket(bearerToken(req));
          send(res, 200, { url: `${BASE_PATH}/download?ticket=${ticket}` });
          return;
        }
        case 'GET /download': {
          route = path;
          const { file, size } = await backups.redeem(url.searchParams.get('ticket') ?? '');
          res.writeHead(200, {
            ...HEADERS,
            'content-type': 'application/x-tar',
            'content-length': size,
            'content-disposition': `attachment; filename="${file}"`,
          });
          await pipeline(createReadStream(join(options.workDir, file)), res);
          return;
        }
        default:
          throw new BackupError(404, 'not_found', 'Not found.');
      }
    })()
      .catch((err: unknown) => {
        if (res.headersSent) {
          // Stopped partway through a download: cut it off, so it doesn't look complete.
          res.destroy();
        } else if (err instanceof BackupError) {
          send(res, err.status, { error: err.code, message: err.message });
        } else {
          send(res, 500, { error: 'internal', message: 'Something went wrong. Please try again.' });
        }
      })
      .finally(() => {
        const status = `${String(res.statusCode)}${res.writableFinished || !res.destroyed ? '' : ' (stopped)'}`;
        log(`${req.method ?? '?'} ${route} ${status} ${String(Date.now() - started)}ms`);
      });
  });
}

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function bearerToken(req: IncomingMessage): string {
  return /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
}

const MAX_BODY_BYTES = 8 * 1024;

async function readPassphrases(
  req: IncomingMessage,
): Promise<{ passphrase: string; current: string }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new BackupError(413, 'too_large', 'That request is too large.');
    }
    chunks.push(chunk);
  }
  let body: { passphrase?: unknown; current?: unknown } | null;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof body;
  } catch {
    throw new BackupError(400, 'bad_request', 'Send valid JSON.');
  }
  // One spelling of accented letters, whichever keyboard they come from.
  const text = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC') : '');
  return {
    // No spaces at the ends of a new one: phones add them, and they can't be seen.
    passphrase: text(body?.passphrase).trim(),
    current: text(body?.current),
  };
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
