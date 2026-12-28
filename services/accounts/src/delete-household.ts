import type {
  Login,
  Project,
  ProjectMembership,
  User,
  UserSecurityRequest,
} from '@medplum/fhirtypes';
import { AccountsError, endSessions, type Caller, type Context } from './accounts.ts';
import type { MedplumApi } from './medplum.ts';
import type { Usage } from './usage.ts';

/** How long the person waits for the answer. It goes on after that. */
const ANSWER_WITHIN_MS = 25_000;
const TRIES = 3;

export interface DeleteContext extends Context {
  usage: Usage;
  log?: (line: string) => void;
}

export function parseHouseholdName(body: unknown): string {
  const { name } = (body ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || !name.trim()) {
    throw new AccountsError(400, 'bad_request', 'Type the household’s name to confirm.');
  }
  return name.trim();
}

/**
 * Deletes a household for good: its Medplum project with every record and file, the logins used
 * nowhere else, and its usage data. The web app has the connector forget its portals first.
 *
 * Nobody can sign in to it from the first moment on, so nobody could try again either: this service
 * does that itself. `done` is false if it is still going when the answer is sent.
 */
export async function deleteHousehold(
  ctx: DeleteContext,
  caller: Caller,
  name: string,
  answerWithinMs = ANSWER_WITHIN_MS,
): Promise<{ done: boolean }> {
  const { api } = ctx;
  const project = await api.read<Project>('Project', caller.householdId);
  if (!project || project.superAdmin) {
    throw new AccountsError(404, 'not_found', 'That household is already gone.');
  }
  if (name.toLowerCase() !== (project.name ?? '').trim().toLowerCase()) {
    throw new AccountsError(400, 'bad_request', 'That isn’t this household’s name.');
  }
  const memberships = await api.search<ProjectMembership>('ProjectMembership', {
    project: `Project/${caller.householdId}`,
    _count: '1000',
  });
  const userRefs = new Set(
    memberships.flatMap(({ user }) =>
      user.reference?.startsWith('User/') ? [user.reference] : [],
    ),
  );

  const work = erase(ctx, caller.householdId, userRefs);
  let timer: NodeJS.Timeout | undefined;
  const soon = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, answerWithinMs);
  });
  try {
    const done = await Promise.race([work.then(() => true), soon]);
    if (!done) {
      work.catch(() => undefined);
    }
    return { done };
  } finally {
    clearTimeout(timer);
  }
}

async function erase(
  { api, usage, log }: DeleteContext,
  householdId: string,
  userRefs: ReadonlySet<string>,
): Promise<void> {
  try {
    for (let left = TRIES; left > 0; left -= 1) {
      try {
        await api.expunge('Project', householdId);
        break;
      } catch (err) {
        if (left === 1) {
          throw err;
        }
      }
    }
    await usage.clear(householdId);
    for (const userRef of userRefs) {
      if (!(await deleteUnusedLogin(api, userRef))) {
        const here = `Project/${householdId}`;
        await endSessions(api, userRef, (l) => l.project?.reference === here);
      }
    }
    log?.('deleted a household');
  } catch (err) {
    log?.('deleting a household stopped with an error');
    throw err;
  }
}

/** Deletes a login that is in no household any more. Whoever runs the server always keeps theirs. */
async function deleteUnusedLogin(api: MedplumApi, userRef: string): Promise<boolean> {
  const elsewhere = await api.search<ProjectMembership>('ProjectMembership', {
    user: userRef,
    _count: '1',
  });
  const id = userRef.slice('User/'.length);
  if (elsewhere.length > 0) {
    return false;
  }
  if (!(await api.read<User>('User', id))) {
    return true;
  }
  // Past sign-ins (with internet addresses) and links, then the login itself.
  await expungeAll(api, 'Login', userRef);
  await expungeAll(api, 'UserSecurityRequest', userRef);
  await api.expunge('User', id);
  return true;
}

async function expungeAll(
  api: MedplumApi,
  resourceType: 'Login' | 'UserSecurityRequest',
  userRef: string,
): Promise<void> {
  for (;;) {
    const found = await api.search<Login | UserSecurityRequest>(resourceType, {
      user: userRef,
      _count: '200',
    });
    if (found.length === 0) {
      return;
    }
    for (const { id } of found) {
      await api.expunge(resourceType, id ?? '');
    }
  }
}
