import type { ProjectMembership, User } from '@medplum/fhirtypes';
import {
  AccountsError,
  assertManagesEveryHousehold,
  loadTarget,
  type Caller,
  type Context,
} from './accounts.ts';
import type { Self } from './linked.ts';
import { MedplumError, type MedplumApi } from './medplum.ts';

/**
 * Changing the email address someone signs in with. Medplum lets only the server's admin do that,
 * so this service does it: for the person themselves, after checking their password (an unlocked
 * phone is not enough to take over a login), or for a household admin, who could already get into
 * the login with a new-password link. (People change their own password with Medplum directly.)
 */

export interface EmailChange {
  email: string;
  password: string;
}

/**
 * Stricter than for an invite: Medplum's sign-in turns away addresses it finds odd, so accepting
 * one here would lock the person out.
 */
const EMAIL =
  /^(?=.{3,72}$)(?=[^@]{1,64}@)[a-z0-9_+'&=~-]+(?:\.[a-z0-9_+'&=~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const badRequest = (message: string) => new AccountsError(400, 'bad_request', message);

export function parseEmail(body: unknown): string {
  const { email } = (body ?? {}) as Record<string, unknown>;
  const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!EMAIL.test(address)) {
    throw badRequest('Check the email address. It should look like jane@example.com.');
  }
  return address;
}

export function parseEmailChange(body: unknown): EmailChange {
  const email = parseEmail(body);
  const { password } = body as Record<string, unknown>;
  if (typeof password !== 'string' || !password || password.length > 200) {
    throw badRequest('Enter your password.');
  }
  return { email, password };
}

/** Changes the caller's own email address. */
export async function changeMyEmail(
  ctx: Context,
  self: Self,
  input: EmailChange,
): Promise<{ email: string }> {
  const { api } = ctx;
  const user = await readLogin(api, self.userRef);
  // The password first, so nobody can use this to find out who has a login here.
  const right = await api
    .checkPassword(user.email, input.password, self.householdId)
    .catch((err: unknown) => {
      // Medplum allows a handful of password checks a minute.
      if (err instanceof MedplumError && err.status === 429) {
        throw new AccountsError(
          429,
          'rate_limited',
          'Too many tries in a row. Please wait a minute and try again.',
        );
      }
      throw err;
    });
  if (!right) {
    throw new AccountsError(400, 'wrong_password', 'That password isn’t right. Please try again.');
  }
  await changeEmail(api, self.userRef, user, input.email);
  return { email: input.email };
}

/**
 * A household admin changes someone else's. Like a new-password link, only when the admin runs
 * every household the login is in. The person's password stays the same.
 */
export async function changeTheirEmail(
  ctx: Context,
  caller: Caller,
  membershipId: string,
  email: string,
): Promise<{ email: string }> {
  const { api } = ctx;
  const { userRef } = await loadTarget(api, caller, membershipId);
  if (userRef === caller.userRef) {
    throw badRequest('Changing your own email address needs your password.');
  }
  await assertManagesEveryHousehold(api, caller, userRef);
  await changeEmail(api, userRef, await readLogin(api, userRef), email);
  return { email };
}

type LoginUser = User & { email: string };

async function readLogin(api: MedplumApi, userRef: string): Promise<LoginUser> {
  const user = await api.read<User>('User', userRef.slice('User/'.length));
  if (!user?.email) {
    throw badRequest('This login has no email address.');
  }
  return { ...user, email: user.email };
}

/**
 * In every household the login is in. Medplum then signs the person out everywhere, and invite and
 * new-password links that weren't used stop working.
 */
async function changeEmail(
  api: MedplumApi,
  userRef: string,
  user: LoginUser,
  email: string,
): Promise<void> {
  if (user.email === email) {
    throw badRequest('That’s already the email address.');
  }
  const userId = userRef.slice('User/'.length);
  const taken = await api.search<User>('User', { 'email:exact': email });
  if (taken.some((u) => u.id !== userId)) {
    throw new AccountsError(
      409,
      'conflict',
      'Someone else on this server signs in with that email.',
    );
  }
  await api.updateEmail(userId, email);

  // The email has changed: a problem with these leaves only an old address on show.
  await tidyUp(api, userRef, user, email).catch(() => undefined);
}

async function tidyUp(
  api: MedplumApi,
  userRef: string,
  before: LoginUser,
  email: string,
): Promise<void> {
  // Medplum clears this, but Boshi reads it as "has joined" (see loginState).
  if (before.emailVerified && before.id) {
    await api.patch('User', before.id, [{ op: 'add', path: '/emailVerified', value: true }]);
  }
  // Memberships keep a copy of the email, which is what a household's list of users shows.
  const memberships = await api.search<ProjectMembership>('ProjectMembership', {
    user: userRef,
    _count: '100',
  });
  for (const { id, user } of memberships) {
    if (id && user.reference === userRef && user.display === before.email) {
      await api.patch('ProjectMembership', id, [
        { op: 'replace', path: '/user', value: { ...user, display: email } },
      ]);
    }
  }
}
