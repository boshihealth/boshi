import type {
  AsyncJob,
  OperationOutcome,
  Parameters,
  Project,
  ProjectMembership,
  ProjectMembershipAccess,
  Resource,
} from '@medplum/fhirtypes';

/** A failed call to Medplum. `message` is Medplum's own text, which never holds a secret. */
export class MedplumError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Who a caller's access token belongs to, from Medplum's `auth/me`. */
export interface Me {
  /** "User/…" for a person; "ClientApplication/…" or "Bot/…" for software. */
  userRef: string;
  projectId: string;
  /** The token is for Medplum's own Super Admin project, not a household. */
  superAdminProject: boolean;
  membershipId: string;
}

export interface InviteBody {
  resourceType: 'Patient';
  scope: 'server';
  firstName: string;
  lastName: string;
  email: string;
  sendEmail: false;
  membership: {
    profile: { reference: string };
    admin: boolean;
    access?: ProjectMembershipAccess[];
  };
}

export type JsonPatchOperation =
  { op: 'add' | 'replace'; path: string; value: unknown } | { op: 'remove'; path: string };

/** What the accounts service needs from Medplum. Every call but `me` uses super-admin rights. */
export interface MedplumApi {
  /** Checks a caller's access token with Medplum; throws MedplumError 401 if it is not valid. */
  me(accessToken: string): Promise<Me>;
  read<T extends Resource>(resourceType: T['resourceType'], id: string): Promise<T | undefined>;
  search<T extends Resource>(
    resourceType: T['resourceType'],
    params: Record<string, string>,
  ): Promise<T[]>;
  create<T extends Resource>(resource: T): Promise<T>;
  patch<T extends Resource>(
    resourceType: T['resourceType'],
    id: string,
    operations: JsonPatchOperation[],
  ): Promise<T>;
  delete(resourceType: Resource['resourceType'], id: string): Promise<void>;
  /** Whether this is the password of the login with this email. */
  checkPassword(email: string, password: string, projectId: string): Promise<boolean>;
  /** Medplum's `User/$update-email`, sending no email. Signs the person out everywhere. */
  updateEmail(userId: string, email: string): Promise<void>;
  /** Medplum's `Project/$init`: a new project, with this login (if any) as its owner and admin. */
  createProject(name: string, ownerRef?: string): Promise<Project>;
  /**
   * Medplum's `$expunge`: deletes for good, with every earlier version. For a Project that is
   * everything in it, files included, and can take minutes: this waits until it has finished.
   */
  expunge(resourceType: Resource['resourceType'], id: string): Promise<void>;
  /** Medplum's version, like "5.3.1", or "unknown". */
  version(): Promise<string>;
  /** Medplum's invite (`admin/projects/:id/invite`): makes or finds the login, adds the membership. */
  invite(projectId: string, body: InviteBody): Promise<ProjectMembership>;
}

type Fetch = typeof fetch;

const EXPUNGE_WAIT_MS = 60 * 60_000;

interface Token {
  value: string;
  expiresAt: number;
}

/**
 * Talks to Medplum over HTTP. Signs in as the super-admin client (client credentials) and keeps the
 * token in memory until shortly before it expires. Tokens are never logged.
 */
export class HttpMedplum implements MedplumApi {
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchFn: Fetch;
  private readonly pollMs: number;
  private token: Token | undefined;
  private pendingToken: Promise<Token> | undefined;

  constructor(options: {
    baseUrl: string;
    clientId: string;
    clientSecret: string;
    fetch?: Fetch;
    pollMs?: number;
  }) {
    this.pollMs = options.pollMs ?? 1000;
    this.baseUrl = options.baseUrl;
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.fetchFn = options.fetch ?? fetch;
  }

  async me(accessToken: string): Promise<Me> {
    const response = await this.fetchFn(new URL('auth/me', this.baseUrl), {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    });
    if (response.status === 401 || response.status === 403) {
      throw new MedplumError(401, 'Not signed in');
    }
    const body = (await readJson(response)) as {
      project?: { id?: string; superAdmin?: boolean };
      membership?: { id?: string; user?: { reference?: string } };
    };
    const projectId = body.project?.id;
    const membershipId = body.membership?.id;
    const userRef = body.membership?.user?.reference;
    if (!projectId || !membershipId || !userRef) {
      throw new MedplumError(401, 'Not signed in');
    }
    return { userRef, projectId, membershipId, superAdminProject: !!body.project?.superAdmin };
  }

  async read<T extends Resource>(resourceType: string, id: string): Promise<T | undefined> {
    try {
      return await this.request<T>('GET', `fhir/R4/${resourceType}/${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof MedplumError && (err.status === 404 || err.status === 410)) {
        return undefined;
      }
      throw err;
    }
  }

  async search<T extends Resource>(
    resourceType: string,
    params: Record<string, string>,
  ): Promise<T[]> {
    const query = new URLSearchParams(params).toString();
    const bundle = await this.request<{ entry?: { resource?: T }[] }>(
      'GET',
      `fhir/R4/${resourceType}?${query}`,
    );
    return (bundle.entry ?? []).flatMap((e) => (e.resource ? [e.resource] : []));
  }

  create<T extends Resource>(resource: T): Promise<T> {
    return this.request<T>('POST', `fhir/R4/${resource.resourceType}`, resource);
  }

  patch<T extends Resource>(
    resourceType: string,
    id: string,
    operations: JsonPatchOperation[],
  ): Promise<T> {
    return this.request<T>(
      'PATCH',
      `fhir/R4/${resourceType}/${encodeURIComponent(id)}`,
      operations,
      'application/json-patch+json',
    );
  }

  async delete(resourceType: string, id: string): Promise<void> {
    await this.request('DELETE', `fhir/R4/${resourceType}/${encodeURIComponent(id)}`);
  }

  async checkPassword(email: string, password: string, projectId: string): Promise<boolean> {
    // Medplum's first sign-in step. Without the second it gives no access.
    const response = await this.fetchFn(new URL('auth/login', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ email, password, projectId }),
    });
    let login: string | undefined;
    try {
      ({ login } = (await readJson(response)) as { login?: string });
    } catch (err) {
      if (err instanceof MedplumError && err.status === 400 && /password/i.test(err.message)) {
        return false;
      }
      throw err;
    }
    if (!login) {
      throw new MedplumError(502, 'Medplum did not answer the sign-in.');
    }
    // It was only a check: make sure that sign-in can't be finished.
    await this.patch('Login', login, [{ op: 'add', path: '/revoked', value: true }]);
    return true;
  }

  async updateEmail(userId: string, email: string): Promise<void> {
    await this.request('POST', `fhir/R4/User/${encodeURIComponent(userId)}/$update-email`, {
      resourceType: 'Parameters',
      parameter: [
        { name: 'email', valueString: email },
        { name: 'skipEmailVerification', valueBoolean: true },
      ],
    });
  }

  async createProject(name: string, ownerRef?: string): Promise<Project> {
    // The project comes back directly or wrapped in Parameters.
    const result = await this.request<Project | Parameters>('POST', 'fhir/R4/Project/$init', {
      resourceType: 'Parameters',
      parameter: [
        { name: 'name', valueString: name },
        ...(ownerRef ? [{ name: 'owner', valueReference: { reference: ownerRef } }] : []),
      ],
    });
    const project =
      result.resourceType === 'Project'
        ? result
        : result.parameter?.find((p) => p.name === 'return')?.resource;
    if (project?.resourceType !== 'Project') {
      throw new MedplumError(502, 'Medplum did not return the new project.');
    }
    return project;
  }

  async expunge(resourceType: string, id: string): Promise<void> {
    const outcome = await this.request<OperationOutcome | undefined>(
      'POST',
      `fhir/R4/${resourceType}/${encodeURIComponent(id)}/$expunge`,
      {},
    );
    if (resourceType !== 'Project') {
      return;
    }
    // Done in the background: the answer has the job's address, ending in "job/<id>/status".
    const job = /\/job\/([A-Za-z0-9-]+)\/status$/.exec(outcome?.issue[0]?.diagnostics ?? '')?.[1];
    if (!job) {
      throw new MedplumError(502, 'Medplum did not start deleting.');
    }
    for (const until = Date.now() + EXPUNGE_WAIT_MS; Date.now() < until;) {
      const { status } = await this.request<AsyncJob>('GET', `fhir/R4/job/${job}/status`);
      if (status === 'completed') {
        return;
      }
      // Medplum answers "OK" for these too.
      if (status === 'error' || status === 'cancelled') {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
    throw new MedplumError(502, 'Medplum did not finish deleting.');
  }

  invite(projectId: string, body: InviteBody): Promise<ProjectMembership> {
    return this.request<ProjectMembership>(
      'POST',
      `admin/projects/${encodeURIComponent(projectId)}/invite`,
      body,
    );
  }

  async version(): Promise<string> {
    try {
      const response = await this.fetchFn(new URL('healthcheck', this.baseUrl));
      const { version } = (await response.json()) as { version?: string };
      // "5.3.1-87a80a0": version and build.
      return /^\d+\.\d+\.\d+/.exec(version ?? '')?.[0] ?? 'unknown';
    } catch {
      return 'unknown';
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    contentType = 'application/fhir+json',
    retried = false,
  ): Promise<T> {
    const token = await this.getToken();
    const response = await this.fetchFn(new URL(path, this.baseUrl), {
      method,
      headers: {
        authorization: `Bearer ${token.value}`,
        accept: 'application/fhir+json',
        // Medplum only returns meta.project (which household a resource is in) in extended mode.
        'x-medplum': 'extended',
        ...(body === undefined ? {} : { 'content-type': contentType }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 401 && !retried) {
      // The token may have been revoked or the server restarted: sign in again, once.
      this.token = undefined;
      return this.request<T>(method, path, body, contentType, true);
    }
    return (await readJson(response)) as T;
  }

  private async getToken(): Promise<Token> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) {
      return this.token;
    }
    this.pendingToken ??= this.signIn().finally(() => {
      this.pendingToken = undefined;
    });
    this.token = await this.pendingToken;
    return this.token;
  }

  private async signIn(): Promise<Token> {
    const response = await this.fetchFn(new URL('oauth2/token', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }).toString(),
    });
    if (!response.ok) {
      // Medplum's error text never includes the secret, but keep this message fixed anyway.
      throw new MedplumError(
        502,
        `The accounts service could not sign in to Medplum (HTTP ${String(response.status)}). Check BOSHI_SETUP_CLIENT_ID and BOSHI_SETUP_CLIENT_SECRET.`,
      );
    }
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) {
      throw new MedplumError(502, 'Medplum did not return an access token.');
    }
    return {
      value: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    };
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    throw new MedplumError(response.status, outcomeText(body) ?? `HTTP ${String(response.status)}`);
  }
  return body;
}

/** The first issue's text from an OperationOutcome. */
export function outcomeText(body: unknown): string | undefined {
  const issue = (
    body as { issue?: { details?: { text?: string }; diagnostics?: string }[] } | undefined
  )?.issue?.[0];
  return issue?.details?.text ?? issue?.diagnostics;
}
