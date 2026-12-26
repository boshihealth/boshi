import type { MedplumClient } from '@medplum/core';
import { callBoshiService } from '../people/accounts-api.ts';

/** Boshi's backup service (services/backup), on the web app's own address. */
const BACKUP = {
  base: '/api/backup',
  unreachable:
    'Boshi’s backup service isn’t answering. Whoever runs your Boshi server can check that it’s running.',
};

/** How the newest backup stands. */
export type BackupStatus = {
  /** When the backup passphrase was chosen (ISO date-time); missing until then. */
  passphraseSetAt?: string;
} & (
  | { state: 'none' | 'making' | 'failed' }
  | {
      state: 'ready';
      file: string;
      /** In bytes. */
      size: number;
      /** ISO date-time after which the server deletes it. */
      until: string;
    }
);

/** Refused (403) for everyone but the person who runs the server. */
export const loadBackupStatus = (medplum: MedplumClient): Promise<BackupStatus> =>
  callBoshiService(medplum, BACKUP, 'GET', '/status');

/** Starts making a backup; `loadBackupStatus` then tells how it is going. */
export const startBackup = (medplum: MedplumClient): Promise<BackupStatus> =>
  callBoshiService(medplum, BACKUP, 'POST', '/start');

/** A passphrase of random words. */
export async function suggestBackupPassphrase(medplum: MedplumClient): Promise<string> {
  const { passphrase } = await callBoshiService<{ passphrase: string }>(
    medplum,
    BACKUP,
    'POST',
    '/suggestion',
  );
  return passphrase;
}

/** Sets the passphrase for later backups. `current` is needed once there is one. */
export const setBackupPassphrase = (
  medplum: MedplumClient,
  passphrase: string,
  current: string,
): Promise<BackupStatus> =>
  callBoshiService(medplum, BACKUP, 'POST', '/passphrase', { passphrase, current });

/** Downloads the finished backup as the browser does any file, however large it is. */
export async function downloadBackup(medplum: MedplumClient): Promise<void> {
  const { url } = await callBoshiService<{ url: string }>(medplum, BACKUP, 'POST', '/ticket');
  window.location.assign(url);
}
