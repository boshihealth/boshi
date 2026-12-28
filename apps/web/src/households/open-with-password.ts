import type { MedplumClient } from '@medplum/core';
import type { User } from '@medplum/fhirtypes';
import { signIn, type Credentials } from '../auth.ts';
import { currentHousehold, knownHouseholds, rememberHouseholds } from './households.ts';

/** The email address the signed-in person signs in with. */
export async function loadMyEmail(medplum: MedplumClient): Promise<string> {
  const me = await medplum.get<{ user: User }>('auth/me', { cache: 'no-cache' });
  return me.user.email ?? '';
}

/** Opens another household of the signed-in person with their password. */
export async function openWithPassword(
  medplum: MedplumClient,
  password: string,
  projectId: string,
): Promise<void> {
  const email = await loadMyEmail(medplum);
  await signInKeepingHouseholds(medplum, { email, password }, projectId);
}

/**
 * Signs in to one household without forgetting the others. Signing in to one only tells the device
 * about that one, so the others it knew are put back: without them, there would be no way to
 * switch back.
 */
export async function signInKeepingHouseholds(
  medplum: MedplumClient,
  credentials: Credentials,
  projectId: string,
): Promise<void> {
  const others = knownHouseholds(medplum).filter((h) => h.projectId !== projectId);
  await signIn(medplum, credentials, projectId);
  const open = currentHousehold(medplum);
  rememberHouseholds([...others, ...(open ? [open] : [])]);
}
