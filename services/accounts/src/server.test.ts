import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeMedplum } from './fake-medplum.ts';
import { RateLimiter } from './rate-limit.ts';
import { createAccountsServer, type ServerOptions } from './server.ts';

let server: Server | undefined;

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
});

async function start(options: Partial<ServerOptions> = {}) {
  const medplum = new FakeMedplum();
  medplum.put({ resourceType: 'Project', id: 'doe' });
  const ann = medplum.addPerson({
    household: 'doe',
    userId: 'ann',
    email: 'ann@example.com',
    admin: true,
    joined: true,
  });
  const bob = medplum.addPerson({
    household: 'doe',
    userId: 'bob',
    email: 'bob@example.com',
    joined: true,
  });
  medplum.signIn('ann-token', ann);
  medplum.signIn('bob-token', bob);
  const lines: string[] = [];
  server = createAccountsServer({
    api: medplum,
    webOrigin: 'https://boshi.example',
    log: (line) => lines.push(line),
    ...options,
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const call = (path: string, init: RequestInit & { token?: string } = {}) =>
    fetch(`http://127.0.0.1:${String(port)}/api/accounts${path}`, {
      ...init,
      headers: {
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  return { medplum, ann, bob, call, lines };
}

describe('accounts server', () => {
  it('answers health checks without a token', async () => {
    const { call } = await start();
    const res = await call('/health');
    expect(res.status).toBe(200);
  });

  it('needs a valid token, and an admin', async () => {
    const { call } = await start();
    expect((await call('/memberships')).status).toBe(401);
    expect((await call('/memberships', { token: 'nope' })).status).toBe(401);
    expect((await call('/memberships', { token: 'bob-token' })).status).toBe(403);
    expect((await call('/memberships', { token: 'ann-token' })).status).toBe(200);
  });

  it('makes a reset link, never cached, and logs no IDs, tokens or secrets', async () => {
    const { call, bob, lines } = await start();
    const res = await call(`/memberships/${bob.id}/password-reset`, {
      method: 'POST',
      token: 'ann-token',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { link: { url: string; expiresAt: string } };
    expect(body.link.url).toMatch(/^https:\/\/boshi\.example\/setpassword\/[^/]+\/[0-9a-f]{64}\?/);
    const secret = body.link.url.split('/')[5]?.split('?')[0] ?? '';
    expect(lines.join('\n')).not.toContain(secret);
    expect(lines.join('\n')).not.toContain('ann-token');
    expect(lines.join('\n')).not.toContain(bob.id);
    expect(lines.some((l) => l.startsWith('POST /memberships/:id/password-reset 200 '))).toBe(true);
  });

  it('turns bad input into plain messages', async () => {
    const { call } = await start();
    const badJson = await call('/invites', { method: 'POST', token: 'ann-token', body: '{' });
    expect(badJson.status).toBe(400);
    const missing = await call('/invites', {
      method: 'POST',
      token: 'ann-token',
      body: JSON.stringify({ firstName: 'Eve' }),
    });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { message: string }).message).toMatch(/last name/);
    const notJson = await call('/invites', {
      method: 'POST',
      token: 'ann-token',
      body: 'x',
      headers: { 'content-type': 'text/plain' },
    });
    expect(notJson.status).toBe(415);
    const huge = await call('/invites', {
      method: 'POST',
      token: 'ann-token',
      body: JSON.stringify({ firstName: 'x'.repeat(20_000) }),
    });
    expect(huge.status).toBe(413);
    expect((await call('/nope', { token: 'ann-token' })).status).toBe(404);
  });

  it('limits requests', async () => {
    const { call, bob } = await start({
      writeLimiter: new RateLimiter({ limit: 2, windowMs: 60_000 }),
      requestLimiter: new RateLimiter({ limit: 4, windowMs: 60_000 }),
    });
    const reset = () =>
      call(`/memberships/${bob.id}/password-reset`, { method: 'POST', token: 'ann-token' });
    expect((await reset()).status).toBe(200);
    expect((await reset()).status).toBe(200);
    expect((await reset()).status).toBe(429);
    expect((await call('/memberships', { token: 'ann-token' })).status).toBe(200);
    expect((await call('/memberships', { token: 'ann-token' })).status).toBe(429);
  });

  it('hides Medplum’s own errors', async () => {
    const { call, medplum } = await start();
    medplum.search = () => Promise.reject(new Error('database password is hunter2'));
    const res = await call('/memberships', { token: 'ann-token' });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('hunter2');
  });
});
