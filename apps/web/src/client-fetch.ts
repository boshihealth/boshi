import { recordsChanged } from './components/kept.ts';

type Fetch = (url: string, options?: RequestInit) => Promise<Response>;

/** The path of a request to Medplum, e.g. "/oauth2/token". */
const pathOf = (url: string) => new URL(url, window.location.origin).pathname;

/**
 * How the app's Medplum client reaches the server. Two things are added to plain `fetch`:
 *
 * - The client signs out when renewing the session gets any answer but yes, even "busy" or "down
 *   for a moment", as during an update. Those become a failed request instead, which it tries
 *   again later. A real no (signed out, password changed, access removed) still signs out.
 * - After records are saved, pages don't show what they kept from before (see kept.ts).
 */
export function clientFetch(send: Fetch = (url, options) => fetch(url, options)): Fetch {
  return async (url, options) => {
    const path = pathOf(url);
    const saves = path.startsWith('/fhir/') && (options?.method ?? 'GET').toUpperCase() !== 'GET';
    try {
      const response = await send(url, options);
      if (path === '/oauth2/token' && (response.status === 429 || response.status >= 500)) {
        throw new Error("The server isn't ready. Please try again in a moment.");
      }
      return response;
    } finally {
      // Even if it failed: the answer can be lost after the server saved it.
      if (saves) {
        recordsChanged();
      }
    }
  };
}
