import { describe, expect, it, vi } from 'vitest';
import { checkDefaultLogin, DEFAULT_LOGIN } from './defaultLogin.ts';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('checkDefaultLogin', () => {
  it("is unsafe when Medplum's default login is let in", async () => {
    const fetchFn = vi.fn(() => Promise.resolve(json(200, { login: 'l1', code: 'c1' })));
    await expect(checkDefaultLogin('http://localhost:8103/', fetchFn)).resolves.toBe('unsafe');
  });

  it('is unsafe when the default login is let in to choose among projects', async () => {
    const fetchFn = vi.fn(() => Promise.resolve(json(200, { login: 'l1', memberships: [] })));
    await expect(checkDefaultLogin('http://localhost:8103/', fetchFn)).resolves.toBe('unsafe');
  });

  it('is safe when the server turns it down', async () => {
    const outcome = {
      resourceType: 'OperationOutcome',
      issue: [
        { severity: 'error', code: 'invalid', details: { text: 'Email or password is invalid' } },
      ],
    };
    const fetchFn = vi.fn(() => Promise.resolve(json(400, outcome)));
    await expect(checkDefaultLogin('http://localhost:8103/', fetchFn)).resolves.toBe('safe');
  });

  it('is unknown when the server is busy, broken or unreachable', async () => {
    for (const status of [429, 500, 503]) {
      const fetchFn = vi.fn(() => Promise.resolve(json(status, {})));
      await expect(checkDefaultLogin('http://localhost:8103/', fetchFn)).resolves.toBe('unknown');
    }
    const offline = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(checkDefaultLogin('http://localhost:8103/', offline)).resolves.toBe('unknown');
  });

  it('sends a bare request that keeps no cookies and leaves the session alone', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(json(400, {})));
    await checkDefaultLogin('http://localhost:8103/', fetchFn);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('http://localhost:8103/auth/login');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('omit');
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(JSON.parse(init?.body as string)).toMatchObject(DEFAULT_LOGIN);
  });
});
