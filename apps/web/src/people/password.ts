import { normalizeErrorString, type MedplumClient } from '@medplum/core';

/** Medplum's rules (5.3.1): at least 8 characters, at most 72 bytes, and not in a known data breach. */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_BYTES = 72;

/** Plain-words version of Medplum's password rules, shown under the password box. */
export const PASSWORD_RULES =
  "At least 8 characters. Boshi checks that it hasn't leaked from another website.";

/** Returns a message for the first problem with a new password, or undefined if it looks fine. */
export function passwordProblem(password: string, confirmation: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return 'Use at least 8 characters.';
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return 'That password is too long. Use up to 72 letters, numbers or symbols.';
  }
  if (password !== confirmation) {
    return "The two passwords don't match.";
  }
  return undefined;
}

/** What to do about a link that no longer works. */
export const ASK_FOR_NEW_LINK =
  'Ask your household admin for a new link (they can send one from Settings, People).';

export interface SetPasswordProblem {
  message: string;
  /** The link itself no longer works, so trying another password won't help. */
  linkDead: boolean;
}

/** Turns Medplum's set-password errors into plain words. */
export function friendlySetPasswordError(err: unknown): SetPasswordProblem {
  const text = normalizeErrorString(err);
  if (/already used/i.test(text)) {
    return {
      message: `This link has already been used. If you chose a password with it, sign in. ${ASK_FOR_NEW_LINK}`,
      linkDead: true,
    };
  }
  if (/expired/i.test(text)) {
    return { message: `This link has expired. ${ASK_FOR_NEW_LINK}`, linkDead: true };
  }
  if (/incorrect secret|invalid request id|missing secret|invalid request type/i.test(text)) {
    return {
      message: `This link doesn't work. Check that the whole link was copied. ${ASK_FOR_NEW_LINK}`,
      linkDead: true,
    };
  }
  if (/breach/i.test(text)) {
    return {
      message:
        "This password has shown up in a data leak on another website, so it isn't safe. Please choose a different one.",
      linkDead: false,
    };
  }
  if (/password must/i.test(text)) {
    return { message: text, linkDead: false };
  }
  return { message: "Your password couldn't be saved. Please try again.", linkDead: false };
}

/** Sets a password with a one-time link's ID and secret (Medplum's public /auth/setpassword). */
export async function setPasswordWithLink(
  medplum: MedplumClient,
  id: string,
  secret: string,
  password: string,
): Promise<void> {
  await medplum.post('auth/setpassword', { id, secret, password });
}
