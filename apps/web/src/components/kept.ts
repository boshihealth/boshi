import type { MedplumClient } from '@medplum/core';

/*
 * What each page showed last, so coming back to it shows that at once while it is read again. Only
 * in this tab's memory, never saved on the device: these are health records, and closing or
 * reloading the app forgets them. So do signing out and switching households (see AppLayout).
 */

interface Kept {
  value: unknown;
  /** `changes` when it was read. */
  at: number;
}

/** By client, so one never sees what another read. */
const kept = new WeakMap<MedplumClient, Map<string, Kept>>();

/** Enough to go around a family's pages without holding on to everything. */
const MOST = 40;

let changes = 0;

/** Names belong to one person in one household, so opening another never shows this one's. */
const scoped = (medplum: MedplumClient, name: string) =>
  [medplum.getProject()?.id, medplum.getProfile()?.id, name].join(' ');

/** Call when records were saved: what was read before then may be out of date. */
export function recordsChanged(): void {
  changes += 1;
}

/** What was last kept under this name, unless records were saved since it was read. */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- names what was kept
export function recall<T>(medplum: MedplumClient, name: string): T | undefined {
  const found = kept.get(medplum)?.get(scoped(medplum, name));
  return found?.at === changes ? (found.value as T) : undefined;
}

/** Call before reading; hand what was read to the function this returns. */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- names what was kept
export function startKeeping<T>(medplum: MedplumClient, name: string): (value: T) => void {
  const at = changes;
  const key = scoped(medplum, name);
  return (value) => {
    // Saved to, or signed out, while this was being read.
    if (at !== changes) {
      return;
    }
    const all = kept.get(medplum) ?? new Map<string, Kept>();
    kept.set(medplum, all);
    // Back in as the newest, so the one not used for longest goes first.
    all.delete(key);
    all.set(key, { value, at });
    const [oldest] = all.keys();
    if (all.size > MOST && oldest !== undefined) {
      all.delete(oldest);
    }
  };
}

export function forgetKept(medplum: MedplumClient): void {
  kept.delete(medplum);
  // So a read still under way isn't kept either.
  changes += 1;
}
