import type { MedplumClient } from '@medplum/core';
import type { User } from '@medplum/fhirtypes';
import { signIn } from '../auth.ts';
import { currentHousehold, knownHouseholds, rememberHouseholds } from './households.ts';

/**
 * Opens another household of the signed-in person with their password. Signing in to one household
 * only tells the device about that one, so the others it knew are put back: without them, there
 * would be no way to switch back.
 */
export async function openWithPassword(
  medplum: MedplumClient,
  password: string,
  projectId: string,
): Promise<void> {
  const others = knownHouseholds(medplum).filter((h) => h.projectId !== projectId);
  const me = await medplum.get<{ user: User }>('auth/me', { cache: 'no-cache' });
  await signIn(medplum, { email: me.user.email ?? '', password }, projectId);
  const open = currentHousehold(medplum);
  rememberHouseholds([...others, ...(open ? [open] : [])]);
}
