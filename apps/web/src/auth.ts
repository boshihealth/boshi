import type { LoginAuthenticationResponse, MedplumClient } from '@medplum/core';
import {
  currentHousehold,
  householdsFromMemberships,
  lastHousehold,
  orderHouseholds,
  rememberHouseholds,
  rememberLastHousehold,
  SUPER_ADMIN_PROJECT_NAME,
  type HouseholdOption,
} from './households/households.ts';

export { SUPER_ADMIN_PROJECT_NAME };

export interface Credentials {
  email: string;
  password: string;
}

/**
 * Asks Medplum to let this device renew the session, which otherwise ends after an hour. It then
 * lasts until two weeks go by without opening Boshi. Signing out, a new password or email address,
 * and losing access all still end it.
 */
const STAY_SIGNED_IN = { scope: 'openid offline_access' };

/** How a sign-in went: in, or the person is in several households and picks one. */
export type SignInResult =
  { kind: 'signed-in' } | { kind: 'choose'; login: string; households: HouseholdOption[] };

/**
 * Signs in with email and password. Logins belong to the server, not one household, so nothing
 * but the email and password is needed:
 * - one household: straight in;
 * - several: returns them (last opened first) for the person to choose, then call finishSignIn;
 * - none, only Medplum's admin project: in to that, which means this is a fresh server and
 *   setup runs. Medplum's admin project is never offered as a household.
 * `projectId` opens that household directly (setup and switching households use it).
 */
export async function startSignIn(
  medplum: MedplumClient,
  credentials: Credentials,
  projectId?: string,
): Promise<SignInResult> {
  const response = await medplum.startLogin({
    ...credentials,
    ...STAY_SIGNED_IN,
    ...(projectId ? { projectId } : {}),
  });
  if (response.mfaRequired || response.mfaEnrollRequired) {
    throw new Error('This account uses two-step sign-in, which Boshi does not support yet.');
  }
  if (response.code) {
    await finishWithCode(medplum, response.code, undefined);
    return { kind: 'signed-in' };
  }
  const memberships = response.memberships ?? [];
  const households = householdsFromMemberships(memberships);
  if (households.length === 0) {
    const admin = memberships.find((m) => m.project.display === SUPER_ADMIN_PROJECT_NAME);
    if (!admin?.id) {
      throw new Error('This account is not part of any household yet.');
    }
    await finishSignIn(medplum, response.login, admin.id, []);
    return { kind: 'signed-in' };
  }
  const only = households.length === 1 ? households[0] : undefined;
  if (only?.membershipId) {
    await finishSignIn(medplum, response.login, only.membershipId, households);
    return { kind: 'signed-in' };
  }
  return { kind: 'choose', login: response.login, households: orderHouseholds(households) };
}

/** Finishes a sign-in in the chosen membership's household. */
export async function finishSignIn(
  medplum: MedplumClient,
  login: string,
  membershipId: string,
  households: readonly HouseholdOption[],
): Promise<void> {
  const chosen = await medplum.post<LoginAuthenticationResponse>('auth/profile', {
    login,
    profile: membershipId,
  });
  if (!chosen.code) {
    throw new Error('Sign-in did not complete. Please try again.');
  }
  await finishWithCode(medplum, chosen.code, households);
}

async function finishWithCode(
  medplum: MedplumClient,
  code: string,
  households: readonly HouseholdOption[] | undefined,
): Promise<void> {
  await medplum.processCode(code);
  const open = currentHousehold(medplum);
  if (households && households.length > 0) {
    rememberHouseholds(households);
  } else {
    // Medplum went straight in: this household is the only one this sign-in knows about.
    rememberHouseholds(open ? [open] : []);
  }
  rememberLastHousehold(open?.projectId);
}

/**
 * Signs in without asking anything: to `projectId` if given, else to the household opened last
 * on this device, else the first. For setup and the set-password page, which can't stop to ask.
 */
export async function signIn(
  medplum: MedplumClient,
  credentials: Credentials,
  projectId?: string,
): Promise<void> {
  const result = await startSignIn(medplum, credentials, projectId);
  if (result.kind === 'choose') {
    const last = lastHousehold();
    const pick = result.households.find((h) => h.projectId === last) ?? result.households[0];
    if (!pick?.membershipId) {
      throw new Error('This account is not part of any household yet.');
    }
    await finishSignIn(medplum, result.login, pick.membershipId, result.households);
  }
}
