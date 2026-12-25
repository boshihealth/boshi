import type { MedplumClient } from '@medplum/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useSyncExternalStore } from 'react';
import { isPopupOpen } from './back-closes.ts';

/*
 * Keeps an open screen up to date with what was changed on another device. The server has the only
 * copy of the records, and a screen reads them when it opens; this makes it read them again when
 * someone comes back to it, and every minute while it is in view.
 */

const EVERY_MS = 60_000;
/** Coming back often fires several events at once. */
const AT_MOST_EVERY_MS = 5_000;

let version = 0;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Changes when records should be read again: add it to what a loading effect depends on. */
export const useFreshKey = (): number => useSyncExternalStore(subscribe, () => version);

/**
 * Not while a pop-up is open: an edit must be saved against the version it was started from, so
 * the server can refuse it if someone else changed the record meanwhile.
 */
const canRefresh = () => document.visibilityState === 'visible' && !isPopupOpen();

/** Whether the server answers. Away from home it doesn't, and what is on screen should stay. */
async function serverAnswers(medplum: MedplumClient): Promise<boolean> {
  try {
    await medplum.search('Patient', { _summary: 'count' }, { cache: 'no-cache' });
    return true;
  } catch {
    return false;
  }
}

/** Runs the refreshing. Use it once, around the signed-in pages. */
export function useKeepFresh(): void {
  const medplum = useMedplum();
  useEffect(() => {
    let stopped = false;
    let last = Date.now();
    const refresh = async () => {
      if (!canRefresh() || Date.now() - last < AT_MOST_EVERY_MS) {
        return;
      }
      last = Date.now();
      // Asked again after the wait: a pop-up can have opened meanwhile.
      if ((await serverAnswers(medplum)) && !stopped && canRefresh()) {
        version += 1;
        listeners.forEach((listener) => {
          listener();
        });
      }
    };
    const onReturn = () => void refresh();
    const timer = setInterval(onReturn, EVERY_MS);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', onReturn);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, [medplum]);
}
