/*
 * Directions to a provider's address, in the map app the person actually uses.
 * - Android: a `geo:` link, which Android hands to whichever map app is set as the default.
 * - iPhone and iPad: web links don't follow a "default map app" there, so the first time the
 *   parent asks which app to use (Apple Maps, Google Maps or Waze) and this device remembers it.
 * - Computers: Google Maps on the web unless they choose another.
 * These are only links: nothing is sent to any map service until the parent taps one.
 */

/** What kind of device this is, for maps. */
export type MapsPlatform = 'apple' | 'android' | 'web';

/** A map app to open: one of the three offered, or Android's default (`geo:`). */
export type MapApp = 'apple' | 'google' | 'waze' | 'default';

export const MAP_APP_LABELS: Record<MapApp, string> = {
  apple: 'Apple Maps',
  google: 'Google Maps',
  waze: 'Waze',
  default: 'your map app',
};

/** The apps a parent can choose between. */
export const CHOOSABLE_MAP_APPS: readonly MapApp[] = ['apple', 'google', 'waze'];

/**
 * The kind of device, from what the browser says about itself. iPadOS reports itself as a Mac,
 * so a "Mac" with a touch screen is an iPad.
 */
export function mapsPlatform(userAgent: string, maxTouchPoints = 0): MapsPlatform {
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return 'apple';
  }
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) {
    return 'apple';
  }
  if (/Android/i.test(userAgent)) {
    return 'android';
  }
  return 'web';
}

/** The platform of the browser this runs in. */
export function currentMapsPlatform(): MapsPlatform {
  if (typeof navigator === 'undefined') {
    return 'web';
  }
  return mapsPlatform(navigator.userAgent, navigator.maxTouchPoints);
}

/** A link that searches for the address in a map app, or undefined if there is no address. */
export function directionsHref(address: string | undefined, app: MapApp): string | undefined {
  const query = address?.trim();
  if (!query) {
    return undefined;
  }
  const q = encodeURIComponent(query);
  switch (app) {
    case 'apple':
      return `https://maps.apple.com/?q=${q}`;
    case 'waze':
      return `https://waze.com/ul?q=${q}&navigate=yes`;
    case 'default':
      return `geo:0,0?q=${q}`;
    case 'google':
      // Opens the Google Maps app when it is installed, the website otherwise.
      return `https://www.google.com/maps/search/?api=1&query=${q}`;
  }
}

/**
 * The app Directions opens on this device, or undefined if the parent must choose first (an
 * iPhone or iPad with no choice saved). Android always uses its own default.
 */
export function mapAppFor(platform: MapsPlatform, saved: MapApp | undefined): MapApp | undefined {
  if (platform === 'android') {
    return 'default';
  }
  if (saved && CHOOSABLE_MAP_APPS.includes(saved)) {
    return saved;
  }
  return platform === 'web' ? 'google' : undefined;
}

/** Whether the parent can pick a map app on this device (everywhere but Android). */
export const canChooseMapApp = (platform: MapsPlatform) => platform !== 'android';

/** Web map pages open in a new tab; app links (and the iPhone's universal links) open in place. */
export const opensInNewTab = (platform: MapsPlatform) => platform === 'web';

const STORAGE_KEY = 'boshi.mapApp';

/** The map app chosen on this device, if any. */
export function readMapApp(): MapApp | undefined {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return CHOOSABLE_MAP_APPS.find((app) => app === stored);
  } catch {
    // Storage can be blocked (private browsing); ask again next time.
    return undefined;
  }
}

export function storeMapApp(app: MapApp): void {
  try {
    localStorage.setItem(STORAGE_KEY, app);
  } catch {
    // The choice just won't be remembered.
  }
}
