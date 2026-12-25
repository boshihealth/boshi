import type { AccessPolicy, Bundle, ClientApplication, Patient } from '@medplum/fhirtypes';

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
  /** The token is for Medplum's own Super Admin project, not a household. */
  superAdminProject: boolean;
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
        membership?: { admin?: boolean; user?: { reference?: string } };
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
              'content-type': path.startsWith('fhir/')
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
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new MedplumError(503);
    }
  }
}
