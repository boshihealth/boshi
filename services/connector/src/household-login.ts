import { AccessPolicyTags } from '@boshi/fhir-model';
import { MEMBER_RECORD_TYPES, SHARED_RECORD_TYPES } from '@boshi/phr';
import type { AccessPolicy, AccessPolicyResource } from '@medplum/fhirtypes';
import { HouseholdSession, type Medplum } from './medplum.ts';
import type { HouseholdLogin, Store } from './store.ts';

const READ: AccessPolicyResource['interaction'] = ['read', 'vread', 'search', 'history'];
/** No delete: the connector adds and updates records, and never removes a family's data. */
const WRITE: AccessPolicyResource['interaction'] = [
  'create',
  'update',
  'read',
  'vread',
  'search',
  'history',
];

/**
 * What the connector may touch in a household: health records, their files, and who the members
 * are (read-only). Not logins, access policies, settings, or anything else.
 */
export function buildConnectorPolicy(): AccessPolicy {
  return {
    resourceType: 'AccessPolicy',
    meta: { tag: [AccessPolicyTags.connector] },
    name: 'Boshi: patient portal connector',
    resource: [
      { resourceType: 'Patient', interaction: READ },
      ...[...MEMBER_RECORD_TYPES, ...SHARED_RECORD_TYPES, 'Provenance'].map((resourceType) => ({
        resourceType,
        interaction: WRITE,
      })),
      { resourceType: 'Binary', interaction: ['create', 'read', 'vread'] },
    ],
  };
}

/** The connector's limited login in one household, made with the admin's own rights when needed. */
export class HouseholdLogins {
  private readonly medplum: Medplum;
  private readonly store: Store;
  private readonly pending = new Map<string, Promise<string>>();

  constructor(medplum: Medplum, store: Store) {
    this.medplum = medplum;
    this.store = store;
  }

  /** Returns a working access token for the limited login, creating the login the first time. */
  ensure(adminToken: string, householdId: string): Promise<string> {
    // Two admins (or a double tap) at once must not make two logins.
    const existing = this.pending.get(householdId);
    if (existing) {
      return existing;
    }
    const run = this.ensureNow(adminToken, householdId).finally(() => {
      this.pending.delete(householdId);
    });
    this.pending.set(householdId, run);
    return run;
  }

  /** The limited login on its own, for work that goes on after the admin's request has ended. */
  session(householdId: string): HouseholdSession {
    return new HouseholdSession(this.medplum, async () => {
      const token = await this.signIn(householdId);
      if (!token) {
        throw new Error('Medplum refused the connector login.');
      }
      return token;
    });
  }

  /** Signs in as the limited login. Undefined if there is none, or it no longer works. */
  async signIn(householdId: string): Promise<string | undefined> {
    const saved = this.store.read().logins[householdId];
    return saved && (await this.medplum.signIn(saved.clientId, saved.clientSecret));
  }

  private async ensureNow(adminToken: string, householdId: string): Promise<string> {
    const policy = await this.ensurePolicy(adminToken);
    const token = await this.signIn(householdId);
    if (token) {
      return token;
    }
    // First time, or the login was removed in Medplum's admin app.
    const client = await this.medplum.createClient(adminToken, householdId, {
      name: 'Boshi connector',
      description: 'Brings in records from patient portals. Made by Boshi; limited to records.',
      accessPolicy: { reference: `AccessPolicy/${policy}` },
    });
    if (!client.id || !client.secret) {
      throw new Error('Medplum returned no login.');
    }
    const login: HouseholdLogin = { clientId: client.id, clientSecret: client.secret };
    await this.store.update((data) => {
      data.logins[householdId] = login;
    });
    const newToken = await this.medplum.signIn(login.clientId, login.clientSecret);
    if (!newToken) {
      throw new Error('Medplum refused the new login.');
    }
    return newToken;
  }

  /** Finds or creates the policy, and brings it up to date after a Boshi update. Returns its id. */
  private async ensurePolicy(adminToken: string): Promise<string> {
    const wanted = buildConnectorPolicy();
    const found = await this.medplum.findPolicy(adminToken, AccessPolicyTags.connector);
    if (found?.id && rules(found) === rules(wanted)) {
      return found.id;
    }
    const saved = await this.medplum.savePolicy(adminToken, {
      ...found,
      ...wanted,
      meta: { ...found?.meta, ...wanted.meta },
    });
    if (!saved.id) {
      throw new Error('Medplum returned no policy.');
    }
    return saved.id;
  }
}

/** The policy's rules in a fixed order, to compare two policies. */
const rules = (policy: AccessPolicy) =>
  (policy.resource ?? [])
    .map(({ resourceType, interaction, ...rest }) =>
      [resourceType, [...(interaction ?? ['any'])].sort().join(), JSON.stringify(rest)].join(' '),
    )
    .sort()
    .join('\n');
