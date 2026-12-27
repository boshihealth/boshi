import type { MedplumClient } from '@medplum/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useSyncExternalStore } from 'react';
import { callAccounts } from '../people/accounts-api.ts';
import { canChangeSettings } from './household.ts';

export interface Release {
  version: string;
  /** Untrusted text from GitHub: show it as plain text only. */
  notes: string;
  url: string;
  /** ISO date-time. */
  publishedAt?: string;
}

/** Every release, on GitHub. */
export const RELEASES_URL = 'https://github.com/boshihealth/boshi/releases';

/** From the accounts service, which asks GitHub about once a day (ADR-025). Phones never do. */
export interface UpdateStatus {
  /** False when whoever runs the server turned the check off. */
  enabled: boolean;
  /** The server's version. */
  current: string;
  /** ISO date-time. */
  checkedAt?: string;
  /** Only there if there is a newer release. */
  newer?: Release;
  /** The latest releases, newest version first. */
  releases: Release[];
}

/** What to type on the computer that runs Boshi, in Boshi's folder. */
export const UPDATE_COMMAND = './boshi update';

// Shared by the cog menu and the Updates page, so checking there updates both.
let status: UpdateStatus | undefined;
const listeners = new Set<() => void>();

function setStatus(next: UpdateStatus | undefined): void {
  status = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For household admins: what the server last found. Undefined for others, or if it isn't answering. */
export function useUpdateStatus(): UpdateStatus | undefined {
  const medplum = useMedplum();
  const admin = canChangeSettings(medplum);
  useEffect(() => {
    if (admin) {
      callAccounts<UpdateStatus>(medplum, 'GET', '/updates')
        .then(setStatus)
        .catch(() => undefined);
    }
  }, [medplum, admin]);
  const current = useSyncExternalStore(subscribe, () => status);
  return admin ? current : undefined;
}

/** Asks the server to look now. False if GitHub couldn't be reached. */
export async function checkForUpdates(medplum: MedplumClient): Promise<boolean> {
  const { reached, ...found } = await callAccounts<UpdateStatus & { reached: boolean }>(
    medplum,
    'POST',
    '/updates/check',
  );
  setStatus(found);
  return reached;
}
