import type { AddressInfo } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeMedplum } from './fake-medplum.ts';
import { RateLimiter } from './rate-limit.ts';
import { UpdateCheck } from './updates.ts';
import { Usage } from './usage.ts';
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
    usage: new Usage({
      api: medplum,
      dataDir: await mkdtemp(join(tmpdir(), 'boshi-usage-')),
      serverAllows: true,
      boshiVersion: '0.1.0',
    }),
    updates: new UpdateCheck({
      dataDir: await mkdtemp(join(tmpdir(), 'boshi-updates-')),
      enabled: true,
      currentVersion: '0.1.0',
      releasesUrl: 'http://releases.example',
      fetch: () =>
        Promise.resolve(Response.json([{ tag_name: 'v0.2.0', draft: false, prerelease: false }])),
    }),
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

  it('lets anyone change their own email, and logs neither it nor the password', async () => {
    const { medplum, call, lines } = await start();
    medplum.passwords.set('bob@example.com', 'bob-secret');
    const theirs = await call('/memberships/any/email', {
      method: 'POST',
      token: 'bob-token',
      body: JSON.stringify({ email: 'x@new.example' }),
    });
    expect(theirs.status).toBe(403);
    const change = (password: string) =>
      call('/me/email', {
        method: 'POST',
        token: 'bob-token',
        body: JSON.stringify({ email: 'bob@new.example', password }),
      });
    expect((await change('wrong')).status).toBe(400);
    const res = await change('bob-secret');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: 'bob@new.example' });
    expect(lines.join('\n')).not.toMatch(/new\.example|bob-secret/);
  });

  it('tells only admins about a newer release', async () => {
    const { call } = await start();
    expect((await call('/updates', { token: 'bob-token' })).status).toBe(403);
    expect((await call('/updates/check', { method: 'POST', token: 'bob-token' })).status).toBe(403);
    const before = (await (await call('/updates', { token: 'ann-token' })).json()) as object;
    expect(before).toEqual({ enabled: true, current: '0.1.0', releases: [] });
    const res = await call('/updates/check', { method: 'POST', token: 'ann-token' });
    expect(await res.json()).toMatchObject({ current: '0.1.0', newer: { version: '0.2.0' } });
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

  it('takes usage counts from anyone in the household, and shows admins what was sent', async () => {
    const { call } = await start();
    const send = (token: string, body: unknown) =>
      call('/usage', { method: 'POST', token, body: JSON.stringify(body) });
    const good = { features: { 'page.home': 1 }, errors: [] };
    expect((await send('nope', good)).status).toBe(401);
    expect((await send('bob-token', good)).status).toBe(200);
    expect((await send('bob-token', { features: { 'page.jane': 1 }, errors: [] })).status).toBe(
      400,
    );
    expect((await call('/usage', { token: 'bob-token' })).status).toBe(403);
    const status = await call('/usage', { token: 'ann-token' });
    expect(await status.json()).toEqual({ serverAllows: true });
  });

  it('hides Medplum’s own errors', async () => {
    const { call, medplum } = await start();
    medplum.search = () => Promise.reject(new Error('database password is hunter2'));
    const res = await call('/memberships', { token: 'ann-token' });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('hunter2');
  });
});
