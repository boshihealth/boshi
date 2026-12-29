import { describe, expect, it, vi } from 'vitest';
import { readConfig } from './config.ts';
import { HttpMedplum, MedplumError } from './medplum.ts';

/** The address a fetch call was made to. */
function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('HttpMedplum', () => {
  it('signs in with client credentials once, and sends extended-mode FHIR requests', async () => {
    const fetchFn = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = urlOf(input);
      if (url.endsWith('oauth2/token')) {
        return Promise.resolve(json(200, { access_token: 'admin-token', expires_in: 3600 }));
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer admin-token');
      expect(new Headers(init?.headers).get('x-medplum')).toBe('extended');
      return Promise.resolve(
        json(200, { resourceType: 'Bundle', entry: [{ resource: { id: 1 } }] }),
      );
    });
    const api = new HttpMedplum({
      baseUrl: 'http://medplum:8103/',
      clientId: 'cid',
      clientSecret: 'csecret',
      fetch: fetchFn,
    });
    await api.search('User', { email: 'a@b.c' });
    await api.search('User', { email: 'a@b.c' });
    const tokenCalls = fetchFn.mock.calls.filter(([u]) => urlOf(u).endsWith('oauth2/token'));
    expect(tokenCalls).toHaveLength(1);
    const form = new URLSearchParams(tokenCalls[0]?.[1]?.body as string);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('client_id')).toBe('cid');
    expect(urlOf(fetchFn.mock.calls[1]?.[0] ?? '')).toBe(
      'http://medplum:8103/fhir/R4/User?email=a%40b.c',
    );
  });

  it('checks a caller with their own token, and treats 401 as signed out', async () => {
    const fetchFn = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get('authorization');
      return Promise.resolve(
        auth === 'Bearer good'
          ? json(200, {
              project: { id: 'doe' },
              membership: { id: 'm1', user: { reference: 'User/u1' } },
            })
          : json(401, { issue: [{ details: { text: 'Unauthorized' } }] }),
      );
    });
    const api = new HttpMedplum({
      baseUrl: 'http://medplum:8103/',
      clientId: 'cid',
      clientSecret: 'csecret',
      fetch: fetchFn,
    });
    await expect(api.me('good')).resolves.toEqual({
      userRef: 'User/u1',
      projectId: 'doe',
      membershipId: 'm1',
      superAdminProject: false,
    });
    await expect(api.me('bad')).rejects.toMatchObject({ status: 401 });
  });

  it('returns undefined for a missing resource and Medplum’s text for other errors', async () => {
    const fetchFn = vi.fn((input: string | URL | Request) => {
      const url = urlOf(input);
      if (url.endsWith('oauth2/token')) {
        return Promise.resolve(json(200, { access_token: 't' }));
      }
      if (url.includes('Patient/')) {
        return Promise.resolve(json(404, { issue: [{ details: { text: 'Not found' } }] }));
      }
      return Promise.resolve(
        json(409, { issue: [{ details: { text: 'User is already a member of this project' } }] }),
      );
    });
    const api = new HttpMedplum({
      baseUrl: 'http://medplum:8103/',
      clientId: 'cid',
      clientSecret: 'csecret',
      fetch: fetchFn,
    });
    await expect(api.read('Patient', 'x')).resolves.toBeUndefined();
    const err: unknown = await api
      .invite('doe', {} as never)
      .catch((e: unknown) => e as MedplumError);
    expect(err).toBeInstanceOf(MedplumError);
    expect((err as MedplumError).message).toMatch(/already a member/);
  });
});

describe('HttpMedplum.checkPassword', () => {
  const setUp = (login: Response) => {
    const fetchFn = vi.fn((input: string | URL | Request) => {
      const url = urlOf(input);
      return Promise.resolve(
        url.endsWith('auth/login')
          ? login
          : json(200, url.endsWith('oauth2/token') ? { access_token: 't' } : {}),
      );
    });
    const api = new HttpMedplum({
      baseUrl: 'http://medplum:8103/',
      clientId: 'cid',
      clientSecret: 'csecret',
      fetch: fetchFn,
    });
    const urls = () => fetchFn.mock.calls.map(([u]) => urlOf(u));
    return { check: () => api.checkPassword('dan@example.com', 'secret', 'doe'), urls };
  };
  const refused = (status: number, text: string) =>
    json(status, { issue: [{ details: { text } }] });

  it('says yes, and cancels the sign-in it started', async () => {
    const { check, urls } = setUp(json(200, { login: 'login-1', code: 'c' }));
    await expect(check()).resolves.toBe(true);
    expect(urls().at(-1)).toBe('http://medplum:8103/fhir/R4/Login/login-1');
  });

  it('says no only when Medplum turned the password down', async () => {
    await expect(setUp(refused(400, 'Email or password is invalid')).check()).resolves.toBe(false);
    await expect(setUp(refused(429, 'Too Many Requests')).check()).rejects.toMatchObject({
      status: 429,
    });
  });
});

describe('expunge', () => {
  /** Medplum answers "OK" for a job that failed too: only its status says so. */
  async function expungeProject(statuses: string[]) {
    const jobUrls: string[] = [];
    const fetchFn = vi.fn((input: string | URL | Request) => {
      const url = urlOf(input);
      if (url.endsWith('oauth2/token')) {
        return Promise.resolve(json(200, { access_token: 'admin-token' }));
      }
      if (url.endsWith('/$expunge')) {
        const diagnostics = 'https://boshi.example/fhir/R4/job/job-1/status';
        return Promise.resolve(json(202, { issue: [{ diagnostics }] }));
      }
      jobUrls.push(url);
      return Promise.resolve(json(200, { status: statuses.shift() }));
    });
    const options = { baseUrl: 'http://medplum:8103/', clientId: 'c', clientSecret: 's' };
    await new HttpMedplum({ ...options, fetch: fetchFn, pollMs: 0 }).expunge('Project', 'doe');
    return jobUrls;
  }

  it('waits until a project is gone, asking at its own address for Medplum', async () => {
    expect(await expungeProject(['accepted', 'active', 'completed'])).toEqual(
      Array(3).fill('http://medplum:8103/fhir/R4/job/job-1/status'),
    );
  });

  it('says when it stopped with an error', async () => {
    await expect(expungeProject(['active', 'error'])).rejects.toThrow(/did not finish/);
  });
});

describe('readConfig', () => {
  const env = {
    BOSHI_ACCOUNTS_MEDPLUM_URL: 'http://medplum-server:8103',
    BOSHI_ACCOUNTS_CLIENT_ID: 'id',
    BOSHI_ACCOUNTS_CLIENT_SECRET: 'secret',
    BOSHI_ACCOUNTS_WEB_ORIGIN: 'https://boshi.example/some/path',
  };

  it('reads settings, using only the origin of the web address', () => {
    expect(readConfig(env)).toEqual({
      medplumUrl: 'http://medplum-server:8103/',
      clientId: 'id',
      clientSecret: 'secret',
      webOrigin: 'https://boshi.example',
      dataDir: './data',
      usageData: true,
      updateCheck: true,
      releasesUrl: 'https://api.github.com/repos/boshihealth/boshi/releases',
      host: '127.0.0.1',
      port: 8104,
    });
  });

  it('takes a second address for the home network, if there is one', () => {
    const homeOrigin = (value: string) =>
      readConfig({ ...env, BOSHI_ACCOUNTS_HOME_ORIGIN: value }).homeOrigin;
    expect(homeOrigin('http://192.168.1.20:8105/')).toBe('http://192.168.1.20:8105');
    expect(homeOrigin('')).toBeUndefined();
    expect(() => homeOrigin('192.168.1.20')).toThrow(/BOSHI_HOME_ORIGIN/);
  });

  it('turns usage data off for anything but a clear "on"', () => {
    const usageData = (value: string) => readConfig({ ...env, BOSHI_USAGE_DATA: value }).usageData;
    expect(['on', '', 'TRUE'].map(usageData)).toEqual([true, true, true]);
    expect(['off', 'false', 'no', '0', 'of'].map(usageData)).toEqual(Array(5).fill(false));
    expect(readConfig({ ...env, BOSHI_UPDATE_CHECK: 'off' }).updateCheck).toBe(false);
  });

  it('names what is missing, without echoing secrets', () => {
    expect(() => readConfig({ ...env, BOSHI_ACCOUNTS_CLIENT_SECRET: '' })).toThrow(
      'Set BOSHI_ACCOUNTS_CLIENT_SECRET.',
    );
    expect(() => readConfig({ ...env, BOSHI_ACCOUNTS_WEB_ORIGIN: 'boshi' })).toThrow(
      /full address/,
    );
    expect(() => readConfig({ ...env, BOSHI_ACCOUNTS_PORT: 'x' })).toThrow(/port/);
  });
});
