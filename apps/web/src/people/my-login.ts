import { normalizeErrorString, type MedplumClient } from '@medplum/core';
import { loadMyEmail, signInKeepingHouseholds } from '../households/open-with-password.ts';
import { callAccounts } from './accounts-api.ts';
import { friendlySetPasswordError } from './password.ts';

/**
 * Changing your own email address or password. Either one signs you out on every device, this one
 * included, so Boshi signs you back in here straight away.
 */

/** The change was saved, but signing in again here didn't work. */
export class SignInAgainError extends Error {}

export async function changeMyPassword(
  medplum: MedplumClient,
  input: { current: string; next: string },
): Promise<void> {
  // Asked first: afterwards this session no longer works.
  const email = await loadMyEmail(medplum);
  try {
    await medplum.post('auth/changepassword', {
      oldPassword: input.current,
      newPassword: input.next,
    });
  } catch (err) {
    throw new Error(
      /incorrect password/i.test(normalizeErrorString(err))
        ? 'Your current password isn’t right. Please try again.'
        : friendlySetPasswordError(err).message,
      { cause: err },
    );
  }
  await signBackIn(medplum, { email, password: input.next });
}

/** The accounts service does it: Medplum lets only the server's admin change an email address. */
export async function changeMyEmail(
  medplum: MedplumClient,
  input: { email: string; password: string },
): Promise<void> {
  const { email } = await callAccounts<{ email: string }>(medplum, 'POST', '/me/email', input);
  await signBackIn(medplum, { email, password: input.password });
}

async function signBackIn(
  medplum: MedplumClient,
  credentials: { email: string; password: string },
): Promise<void> {
  try {
    await signInKeepingHouseholds(medplum, credentials, medplum.getProject()?.id ?? '');
  } catch (err) {
    throw new SignInAgainError('Saved. Please sign in again.', { cause: err });
  }
}
