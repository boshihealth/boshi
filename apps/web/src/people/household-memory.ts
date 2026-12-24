/**
 * Remembers which household this device signs in to.
 *
 * Invited parents get a login that belongs to the household (a "project-scoped" user in Medplum
 * terms), and Medplum only finds such a login when the sign-in names the household. So the
 * household's ID travels in the invite link (`?household=...`) and is remembered on each device
 * after a successful sign-in. The ID is not a secret; it only names which household to look in.
 */

const STORAGE_KEY = 'boshi.household';

/** The URL parameter that carries the household's ID, e.g. in an invite link. */
export const HOUSEHOLD_PARAM = 'household';

const looksLikeId = (value: string | null | undefined): value is string =>
  !!value && /^[A-Za-z0-9-]{1,64}$/.test(value);

export function rememberHousehold(projectId: string | undefined): void {
  if (!looksLikeId(projectId)) {
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, projectId);
  } catch {
    // Private browsing can refuse storage; signing in still works with the link.
  }
}

/** The household named in the current URL, else the one remembered on this device. */
export function rememberedHousehold(search: string = window.location.search): string | undefined {
  const fromUrl = new URLSearchParams(search).get(HOUSEHOLD_PARAM);
  if (looksLikeId(fromUrl)) {
    return fromUrl;
  }
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return looksLikeId(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}
