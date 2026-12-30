import type {
  AccessPolicy,
  Binary,
  Bundle,
  ClientApplication,
  Patient,
  Resource,
} from '@medplum/fhirtypes';
import { setTimeout as delay } from 'node:timers/promises';

/** A failed call to Medplum. Holds only the status: Medplum's text can name records. */
export class MedplumError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Medplum answered HTTP ${String(status)}`);
    this.status = status;
  }
}

/** Who a caller's access token belongs to, from Medplum's `auth/me`. */
export interface Me {
  /** "User/…" for a person; "ClientApplication/…" or "Bot/…" for software. */
  userRef: string;
  projectId: string;
  admin: boolean;
  /** The family member this login belongs to, if it is linked to one. */
  memberId: string | undefined;
  /** The token is for Medplum's own Super Admin project, not a household. */
  superAdminProject: boolean;
}

export interface StoredFile {
  data: Uint8Array<ArrayBuffer>;
  contentType: string | undefined;
}

type Fetch = typeof fetch;

/**
 * Talks to Medplum with whichever token it is given: a household admin's own, or the connector's
 * limited login for that household. This service never holds the super-admin client.
 */
export class Medplum {
  private readonly baseUrl: string;
  private readonly fetchFn: Fetch;

  constructor(baseUrl: string, fetchFn: Fetch = fetch) {
    this.baseUrl = baseUrl;
    this.fetchFn = fetchFn;
  }

  /** Checks a token with Medplum; undefined if it isn't valid. */
  async me(token: string): Promise<Me | undefined> {
    let body;
    try {
      body = await this.request<{
        project?: { id?: string; superAdmin?: boolean };
        membership?: {
          admin?: boolean;
          user?: { reference?: string };
          profile?: { reference?: string };
        };
      }>(token, 'GET', 'auth/me');
    } catch (err) {
      if (err instanceof MedplumError && (err.status === 401 || err.status === 403)) {
        return undefined;
      }
      throw err;
    }
    const projectId = body.project?.id;
    const userRef = body.membership?.user?.reference;
    if (!projectId || !userRef) {
      return undefined;
    }
    return {
      userRef,
      projectId,
      admin: body.membership?.admin === true,
      memberId: /^Patient\/(.+)$/.exec(body.membership?.profile?.reference ?? '')?.[1],
      superAdminProject: body.project?.superAdmin === true,
    };
  }

  /** The member, or undefined if the token can't see them. */
  async readPatient(token: string, id: string): Promise<Patient | undefined> {
    try {
      return await this.request<Patient>(token, 'GET', `fhir/R4/Patient/${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof MedplumError && [400, 403, 404, 410].includes(err.status)) {
        return undefined;
      }
      throw err;
    }
  }

  async findPolicy(
    token: string,
    tag: { system: string; code: string },
  ): Promise<AccessPolicy | undefined> {
    const query = new URLSearchParams({ _tag: `${tag.system}|${tag.code}`, _count: '1' });
    const bundle = await this.request<Bundle<AccessPolicy>>(
      token,
      'GET',
      `fhir/R4/AccessPolicy?${query.toString()}`,
    );
    return bundle.entry?.[0]?.resource;
  }

  /** Creates the policy, or replaces it when it has an id. */
  savePolicy(token: string, policy: AccessPolicy): Promise<AccessPolicy> {
    return policy.id
      ? this.request(token, 'PUT', `fhir/R4/AccessPolicy/${policy.id}`, policy)
      : this.request(token, 'POST', 'fhir/R4/AccessPolicy', policy);
  }

  /** Medplum's own route for a household admin to add a software login, limited by the policy. */
  createClient(
    token: string,
    projectId: string,
    body: { name: string; description: string; accessPolicy: { reference: string } },
  ): Promise<ClientApplication> {
    return this.request(
      token,
      'POST',
      `admin/projects/${encodeURIComponent(projectId)}/client`,
      body,
    );
  }

  /** Signs in as a software login. Undefined when Medplum no longer accepts it. */
  async signIn(clientId: string, clientSecret: string): Promise<string | undefined> {
    const response = await this.send('oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
    });
    if ([400, 401, 403, 404].includes(response.status)) {
      return undefined;
    }
    if (!response.ok) {
      throw new MedplumError(response.status);
    }
    return ((await response.json()) as { access_token?: string }).access_token;
  }

  search(token: string, type: string, params: Record<string, string>): Promise<Bundle> {
    return this.request(token, 'GET', `fhir/R4/${type}?${new URLSearchParams(params).toString()}`);
  }

  transaction(token: string, bundle: Bundle): Promise<Bundle> {
    return this.request(token, 'POST', 'fhir/R4', bundle);
  }

  /** Stores a file that only people who can see the member can open. */
  async upload(
    token: string,
    file: StoredFile,
    memberRef: string,
    filename: string | undefined,
  ): Promise<Binary> {
    const query = filename ? `?${new URLSearchParams({ _filename: filename }).toString()}` : '';
    // Sent as FHIR JSON, Medplum would read the file as a record instead of storing it.
    const type = file.contentType ?? 'application/octet-stream';
    const response = await this.send(`fhir/R4/Binary${query}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': type.startsWith('application/fhir+json') ? 'application/json' : type,
        'x-security-context': memberRef,
      },
      body: file.data,
    });
    if (!response.ok) {
      throw new MedplumError(response.status);
    }
    return (await response.json()) as Binary;
  }

  private async request<T>(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await this.send(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined
          ? {}
          : {
              'content-type': path.startsWith('fhir/R4')
                ? 'application/fhir+json'
                : 'application/json',
            }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new MedplumError(response.status);
    }
    return (await response.json()) as T;
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchFn(new URL(path, this.baseUrl), {
        ...init,
        // Saving a full batch of records can take a small server a while.
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      throw new MedplumError(503);
    }
  }
}

/** The connector's limited login in one household, signing in again when a token runs out. */
export class HouseholdSession {
  private readonly medplum: Medplum;
  private readonly signIn: () => Promise<string>;
  private readonly wait: (ms: number) => Promise<unknown>;
  private token: Promise<string> | undefined;

  constructor(
    medplum: Medplum,
    signIn: () => Promise<string>,
    wait: (ms: number) => Promise<unknown> = delay,
  ) {
    this.medplum = medplum;
    this.signIn = signIn;
    this.wait = wait;
  }

  async search(type: string, params: Record<string, string>): Promise<Resource[]> {
    const bundle = await this.run((token) => this.medplum.search(token, type, params));
    return (bundle.entry ?? []).flatMap((e) => (e.resource ? [e.resource] : []));
  }

  transaction(bundle: Bundle): Promise<Bundle> {
    return this.run((token) => this.medplum.transaction(token, bundle));
  }

  /** Returns the address to put in an attachment. */
  async upload(file: StoredFile, memberRef: string, filename: string | undefined): Promise<string> {
    const { id } = await this.run((token) => this.medplum.upload(token, file, memberRef, filename));
    if (!id) {
      throw new Error('Medplum returned no file.');
    }
    return `Binary/${id}`;
  }

  /** Tries again with a new sign-in, or after a wait when the server is busy or saves collide. */
  private async run<T>(call: (token: string) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const token = (this.token ??= this.signIn());
      try {
        return await call(await token);
      } catch (err) {
        const status = err instanceof MedplumError ? err.status : 0;
        if (attempt >= 3 || ![401, 409, 429].includes(status)) {
          throw err;
        }
        if (status !== 401) {
          await this.wait(attempt * 2000);
        } else if (this.token === token) {
          this.token = undefined;
        }
      }
    }
  }
}
