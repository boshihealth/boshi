// An in-memory stand-in for Medplum, for tests. It copies the parts of Medplum 5.3.1 the service
// relies on: auth/me, super-admin FHIR reads/searches/writes, and the admin invite.
import type {
  Login,
  Project,
  ProjectMembership,
  Resource,
  User,
  UserSecurityRequest,
} from '@medplum/fhirtypes';
import {
  MedplumError,
  type InviteBody,
  type JsonPatchOperation,
  type Me,
  type MedplumApi,
} from './medplum.ts';

type AnyResource = Resource & { id: string; meta?: { project?: string; lastUpdated?: string } };

export class FakeMedplum implements MedplumApi {
  readonly resources = new Map<string, AnyResource>();
  readonly tokens = new Map<string, Me>();
  /** By email. */
  readonly passwords = new Map<string, string>();
  private nextId = 1;
  private clock = Date.parse('2026-12-24T12:00:00Z');

  /** Adds or replaces a resource; `project` sets meta.project. */
  put<T extends Resource>(resource: T, project?: string): T & { id: string } {
    const id = resource.id ?? `id-${String(this.nextId++)}`;
    this.clock += 1000;
    const stored = {
      ...resource,
      id,
      meta: {
        ...resource.meta,
        ...(project ? { project } : {}),
        lastUpdated: new Date(this.clock).toISOString(),
      },
    } as T & AnyResource;
    this.resources.set(`${resource.resourceType}/${id}`, stored);
    return stored;
  }

  all<T extends Resource>(resourceType: T['resourceType']): T[] {
    return [...this.resources.values()].filter((r) => r.resourceType === resourceType) as T[];
  }

  me(accessToken: string): Promise<Me> {
    const me = this.tokens.get(accessToken);
    return me ? Promise.resolve(me) : Promise.reject(new MedplumError(401, 'Unauthorized'));
  }

  read<T extends Resource>(resourceType: string, id: string): Promise<T | undefined> {
    return Promise.resolve(structuredClone(this.resources.get(`${resourceType}/${id}`)) as T);
  }

  search<T extends Resource>(resourceType: string, params: Record<string, string>): Promise<T[]> {
    const matches = [...this.resources.values()].filter((r) => {
      if (r.resourceType !== resourceType) {
        return false;
      }
      const record = r as unknown as Record<string, string | { reference?: string } | undefined>;
      return Object.entries(params).every(([key, value]) => {
        const found = record[key.replace(':exact', '')];
        return (
          key.startsWith('_') || (typeof found === 'object' ? found.reference : found) === value
        );
      });
    });
    return Promise.resolve(structuredClone(matches) as T[]);
  }

  create<T extends Resource>(resource: T): Promise<T> {
    if (resource.id) {
      throw new Error('create with an id');
    }
    return Promise.resolve(structuredClone(this.put(resource, resource.meta?.project)));
  }

  patch<T extends Resource>(
    resourceType: string,
    id: string,
    operations: JsonPatchOperation[],
  ): Promise<T> {
    const existing = this.resources.get(`${resourceType}/${id}`);
    if (!existing) {
      return Promise.reject(new MedplumError(404, 'Not found'));
    }
    const updated: Record<string, unknown> = { ...existing };
    for (const op of operations) {
      if (op.op === 'remove') {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete updated[op.path.slice(1)];
      } else {
        updated[op.path.slice(1)] = op.value;
      }
    }
    return Promise.resolve(
      structuredClone(this.put(updated as unknown as AnyResource, existing.meta?.project)) as T,
    );
  }

  delete(resourceType: string, id: string): Promise<void> {
    this.resources.delete(`${resourceType}/${id}`);
    return Promise.resolve();
  }

  checkPassword(email: string, password: string): Promise<boolean> {
    return Promise.resolve(this.passwords.get(email) === password);
  }

  /** Like Medplum: signs the person out, ends unused links, forgets the email was verified. */
  updateEmail(userId: string, email: string): Promise<void> {
    const user = this.resources.get(`User/${userId}`) as User;
    this.put<User>({ ...user, email, emailVerified: false });
    for (const request of this.all<UserSecurityRequest>('UserSecurityRequest')) {
      if (request.user.reference === `User/${userId}`) {
        this.put({ ...request, used: true });
      }
    }
    for (const [token, me] of this.tokens) {
      if (me.userRef === `User/${userId}`) {
        this.tokens.delete(token);
      }
    }
    return Promise.resolve();
  }

  /** Like Medplum: the owner becomes an admin, with a Practitioner profile. */
  createProject(name: string, ownerRef?: string): Promise<Project> {
    const project = this.put<Project>({
      resourceType: 'Project',
      name,
      ...(ownerRef ? { owner: { reference: ownerRef } } : {}),
      defaultAccessPolicies: [
        { profileType: 'Admin', accessPolicy: { reference: 'AccessPolicy/admin' } },
      ],
    });
    if (!ownerRef) {
      return Promise.resolve(structuredClone(project));
    }
    const profile = this.put({ resourceType: 'Practitioner' }, project.id);
    this.put<ProjectMembership>(
      {
        resourceType: 'ProjectMembership',
        project: { reference: `Project/${project.id}` },
        user: { reference: ownerRef },
        profile: { reference: `Practitioner/${profile.id}`, display: 'Dan Test' },
        admin: true,
      },
      project.id,
    );
    return Promise.resolve(structuredClone(project));
  }

  /** Like Medplum: a project goes with everything in it, but logins belong to the server. */
  expunge(resourceType: string, id: string): Promise<void> {
    for (const [key, resource] of this.resources) {
      if (
        key === `${resourceType}/${id}` ||
        (resourceType === 'Project' && resource.meta?.project === id)
      ) {
        this.resources.delete(key);
      }
    }
    return Promise.resolve();
  }

  version(): Promise<string> {
    return Promise.resolve('5.3.1');
  }

  /** Like Medplum: a server-level login is found by email or made, with a 7-day invite link. */
  invite(projectId: string, body: InviteBody): Promise<ProjectMembership> {
    let user = this.all<User>('User').find((u) => u.email === body.email && !u.project);
    if (user) {
      const ref = `User/${user.id ?? ''}`;
      if (
        this.all<ProjectMembership>('ProjectMembership').some(
          (m) => m.user.reference === ref && m.project.reference === `Project/${projectId}`,
        )
      ) {
        return Promise.reject(new MedplumError(409, 'User is already a member of this project'));
      }
    } else {
      user = this.put<User>({
        resourceType: 'User',
        firstName: body.firstName,
        lastName: body.lastName,
        email: body.email,
      });
      this.put<UserSecurityRequest>({
        resourceType: 'UserSecurityRequest',
        type: 'invite',
        user: { reference: `User/${user.id ?? ''}` },
        secret: 'medplum-secret',
        expiresAt: new Date(this.clock + 7 * 86_400_000).toISOString(),
      });
    }
    const membership = this.put<ProjectMembership>(
      {
        resourceType: 'ProjectMembership',
        project: { reference: `Project/${projectId}` },
        user: { reference: `User/${user.id ?? ''}` },
        profile: body.membership.profile,
        admin: body.membership.admin,
        ...(body.membership.access ? { access: body.membership.access } : {}),
      },
      projectId,
    );
    return Promise.resolve(structuredClone(membership));
  }

  // --- helpers for building test households ----------------------------------------------------

  /** A person with a server-level login in a household; returns their membership. */
  addPerson(options: {
    household: string;
    userId: string;
    email: string;
    admin?: boolean;
    joined?: boolean;
    active?: boolean;
  }): ProjectMembership & { id: string } {
    if (!this.resources.has(`User/${options.userId}`)) {
      this.put<User>({
        resourceType: 'User',
        id: options.userId,
        email: options.email,
        firstName: options.userId,
        lastName: 'Test',
        ...(options.joined ? { emailVerified: true } : {}),
      });
    }
    const patient = this.put({ resourceType: 'Patient' }, options.household);
    return this.put<ProjectMembership>(
      {
        resourceType: 'ProjectMembership',
        project: { reference: `Project/${options.household}` },
        user: { reference: `User/${options.userId}`, display: options.email },
        profile: { reference: `Patient/${patient.id}` },
        admin: options.admin ?? false,
        ...(options.active === false ? { active: false } : {}),
      },
      options.household,
    );
  }

  /** Gives the person an access token for that membership. */
  signIn(token: string, membership: ProjectMembership & { id: string }): void {
    this.tokens.set(token, {
      userRef: membership.user.reference ?? '',
      projectId: membership.project.reference?.slice('Project/'.length) ?? '',
      membershipId: membership.id,
      superAdminProject: false,
    });
  }

  addLogin(userId: string, granted: boolean): void {
    this.put<Login>({
      resourceType: 'Login',
      user: { reference: `User/${userId}` },
      authMethod: 'password',
      authTime: new Date(this.clock).toISOString(),
      ...(granted ? { granted: true } : {}),
    });
  }
}
