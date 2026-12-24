import {
  ClientStorage,
  MedplumClient,
  type IClientStorage,
  type LoginState,
  type MedplumClientOptions,
} from '@medplum/core';
import type { ProjectMembership } from '@medplum/fhirtypes';

/**
 * Households on one server (PRD Data model → Household and people; ADR-007, ADR-020).
 *
 * Each household is a Medplum Project, and its ID is the Project's UUID. Logins belong to the
 * server, so one person can be in several households. Sign-in lists the person's memberships;
 * this module turns them into household choices, remembers them on the device (IDs and names
 * only, never tokens), and switches between them.
 *
 * Switching uses MedplumClient's own list of logins: each household this device has opened keeps
 * its login (as Medplum's admin app does), so going back to it needs no password. A household
 * not opened here yet, or whose login has run out, asks for the password once.
 */

/** Name Medplum gives its built-in server admin project (see Medplum's seed). Never offered. */
export const SUPER_ADMIN_PROJECT_NAME = 'Super Admin';

export interface HouseholdOption {
  projectId: string;
  name: string;
  /** The person's membership in it, when known (needed to finish a sign-in). */
  membershipId?: string;
  /**
   * The person's profile there (e.g. "Patient/123"). A device can hold saved logins for several
   * people (two parents sharing a tablet), so a saved login is only reused if its profile matches.
   */
  profile?: string;
}

const HOUSEHOLDS_KEY = 'boshi.households';
const LAST_KEY = 'boshi.lastHousehold';

const projectIdOf = (reference: string | undefined): string | undefined =>
  reference?.startsWith('Project/') ? reference.slice('Project/'.length) : undefined;

/**
 * The households among a person's memberships, without Medplum's admin project, one per household
 * (someone can have two memberships in one; a Patient profile wins, as that is how Boshi links).
 */
export function householdsFromMemberships(
  memberships: readonly Pick<ProjectMembership, 'id' | 'project' | 'profile'>[],
): HouseholdOption[] {
  const byProject = new Map<string, HouseholdOption>();
  for (const m of memberships) {
    const projectId = projectIdOf(m.project.reference);
    if (!projectId || m.project.display === SUPER_ADMIN_PROJECT_NAME) {
      continue;
    }
    const patient = !!m.profile.reference?.startsWith('Patient/');
    const existing = byProject.get(projectId);
    if (existing && (existing.profile?.startsWith('Patient/') || !patient)) {
      continue;
    }
    byProject.set(projectId, {
      projectId,
      name: m.project.display ?? 'Household',
      ...(m.id ? { membershipId: m.id } : {}),
      ...(m.profile.reference ? { profile: m.profile.reference } : {}),
    });
  }
  return [...byProject.values()];
}

/** The last-opened household first, the rest by name. */
export function orderHouseholds(
  options: readonly HouseholdOption[],
  lastProjectId: string | undefined = lastHousehold(),
): HouseholdOption[] {
  return [...options].sort(
    (a, b) =>
      Number(b.projectId === lastProjectId) - Number(a.projectId === lastProjectId) ||
      a.name.localeCompare(b.name),
  );
}

/** The remembered household list, as stored (checked field by field where it is read). */
function readList(key: string): HouseholdOption[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as HouseholdOption[]) : [];
  } catch {
    return [];
  }
}

function writeString(key: string, value: string | undefined): void {
  try {
    if (value === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
  } catch {
    // Private browsing can refuse storage; everything still works, just without the memory.
  }
}

/** Remembers the person's households on this device: IDs, names and profile references, never tokens. */
export function rememberHouseholds(options: readonly HouseholdOption[]): void {
  writeString(
    HOUSEHOLDS_KEY,
    JSON.stringify(
      options.map(({ projectId, name, profile }) => ({
        projectId,
        name,
        ...(profile ? { profile } : {}),
      })),
    ),
  );
}

export function rememberLastHousehold(projectId: string | undefined): void {
  if (projectId) {
    writeString(LAST_KEY, projectId);
  }
}

export function lastHousehold(): string | undefined {
  try {
    return localStorage.getItem(LAST_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The households the signed-in person belongs to, as far as this device knows: the list from
 * their last sign-in, and always the one that is open.
 */
export function knownHouseholds(medplum: MedplumClient): HouseholdOption[] {
  const result = new Map<string, HouseholdOption>();
  for (const h of readList(HOUSEHOLDS_KEY)) {
    if (typeof h.projectId === 'string' && typeof h.name === 'string') {
      result.set(h.projectId, {
        projectId: h.projectId,
        name: h.name,
        ...(typeof h.profile === 'string' ? { profile: h.profile } : {}),
      });
    }
  }
  const open = currentHousehold(medplum);
  if (open) {
    result.set(open.projectId, open);
  }
  return orderHouseholds([...result.values()]);
}

/** The household that is open, or undefined in Medplum's admin project. */
export function currentHousehold(medplum: MedplumClient): HouseholdOption | undefined {
  const project = medplum.getProject();
  const profile = medplum.getProfile();
  if (!project?.id || project.name === SUPER_ADMIN_PROJECT_NAME) {
    return undefined;
  }
  return {
    projectId: project.id,
    name: project.name ?? 'Household',
    ...(profile?.id ? { profile: `${profile.resourceType}/${profile.id}` } : {}),
  };
}

/** Keeps the remembered list in step after the open household changes (renamed, or "This is me"). */
export function updateRememberedHousehold(medplum: MedplumClient): void {
  const open = currentHousehold(medplum);
  if (!open) {
    return;
  }
  const list = readList(HOUSEHOLDS_KEY);
  rememberHouseholds([...list.filter((h) => h.projectId !== open.projectId), open]);
}

/** This device's saved login for this person in a household, if any (newest wins). */
export function savedLoginFor(
  medplum: MedplumClient,
  household: HouseholdOption,
): LoginState | undefined {
  if (!household.profile) {
    return undefined;
  }
  return medplum
    .getLogins()
    .filter(
      (l) =>
        l.project.reference === `Project/${household.projectId}` &&
        l.profile.reference === household.profile,
    )
    .at(-1);
}

/** Seconds-since-epoch expiry of a JWT, or undefined if it can't be read. */
function tokenExpiry(token: string | undefined): number | undefined {
  const payload = token?.split('.')[1];
  if (!payload) {
    return undefined;
  }
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      exp?: unknown;
    };
    return typeof json.exp === 'number' ? json.exp : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a saved login looks usable: its access token, or the refresh token that renews it,
 * hasn't run out. Checked before switching, because a failed switch would close the household
 * that is open while it tries.
 */
export function isLoginFresh(login: LoginState, now: number = Date.now()): boolean {
  const soon = now / 1000 + 60;
  return [login.accessToken, login.refreshToken].some((t) => (tokenExpiry(t) ?? 0) > soon);
}

/**
 * Opens another household with its saved login. Returns false if a password is needed instead
 * (no saved login, or it has run out), leaving the current household open.
 */
export async function switchHousehold(
  medplum: MedplumClient,
  household: HouseholdOption,
): Promise<boolean> {
  const login = savedLoginFor(medplum, household);
  if (!login || !isLoginFresh(login)) {
    return false;
  }
  const previous = medplum.getActiveLogin();
  try {
    await medplum.setActiveLogin(login);
  } catch {
    if (previous) {
      await medplum.setActiveLogin(previous).catch(() => undefined);
    }
    return false;
  }
  if (medplum.getProject()?.id !== household.projectId) {
    return false;
  }
  rememberLastHousehold(household.projectId);
  return true;
}

/**
 * Storage for a second client that works in another household alongside the open one: its own
 * session stays in memory, but the list of saved logins is shared, so a token it refreshes is
 * saved for later switching too (Medplum replaces a refresh token each time it is used).
 */
class SideStorage implements IClientStorage {
  private readonly memory = new Map<string, string>();
  private readonly shared = new ClientStorage();

  clear(): void {
    this.memory.clear();
  }
  makeKey(key: string): string {
    return key;
  }
  getString(key: string): string | undefined {
    return key === 'logins' ? this.shared.getString(key) : this.memory.get(key);
  }
  setString(key: string, value: string | undefined): void {
    if (key === 'logins') {
      this.shared.setString(key, value);
    } else if (value === undefined) {
      this.memory.delete(key);
    } else {
      this.memory.set(key, value);
    }
  }
  // The generic signatures are IClientStorage's.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  getObject<T>(key: string): T | undefined {
    const raw = this.getString(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  setObject<T>(key: string, value: T): void {
    this.setString(key, value === undefined ? undefined : JSON.stringify(value));
  }
}

export type ClientFactory = (options: MedplumClientOptions) => MedplumClient;

/**
 * A client signed in to another household with this device's saved login, without changing the
 * household that is open, or undefined if there is no usable login for it here.
 */
export async function clientForHousehold(
  medplum: MedplumClient,
  household: HouseholdOption,
  makeClient: ClientFactory = (options) => new MedplumClient(options),
): Promise<MedplumClient | undefined> {
  const login = savedLoginFor(medplum, household);
  if (!login) {
    return undefined;
  }
  const side = makeClient({ baseUrl: medplum.getBaseUrl(), storage: new SideStorage() });
  try {
    await side.setActiveLogin(login);
  } catch {
    return undefined;
  }
  return side.getProject()?.id === household.projectId ? side : undefined;
}
