import { Alert, Button, Code, Group, Loader, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { AccountsApiError } from '../../people/accounts-api.ts';
import {
  downloadBackup,
  loadBackupStatus,
  startBackup,
  type BackupStatus,
} from '../../settings/backup-api.ts';
import { BackupPassphraseModal } from './BackupPassphraseModal.tsx';
import { SettingsSection } from './SettingsSection.tsx';
import { countUse } from '../../settings/usage.ts';

/** How often to look while a backup is being made. */
const POLL_MS = 2000;

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Please try again.';

const sizeText = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(bytes / 1e6, 0.1).toFixed(1)} MB`;

const timeText = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { timeStyle: 'short' });

const dateText = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/**
 * Backing up the whole server. A backup covers every household on it, so this shows only for the
 * person who runs the server.
 */
export function BackupSettings() {
  const medplum = useMedplum();
  const [status, setStatus] = useState<BackupStatus>();
  const [hidden, setHidden] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    loadBackupStatus(medplum)
      .then((loaded) => {
        if (!cancelled) {
          setStatus(loaded);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        if (err instanceof AccountsApiError && err.status === 403) {
          setHidden(true);
        } else {
          setError(errorText(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  const making = status?.state === 'making';
  useEffect(() => {
    if (!making) {
      return;
    }
    let cancelled = false;
    const timer = setInterval(() => {
      loadBackupStatus(medplum)
        .then((loaded) => {
          if (!cancelled) {
            setStatus(loaded);
          }
        })
        // One missed look is no matter; the next may get through.
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [medplum, making]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
      // It may be gone by now: show how things stand.
      await loadBackupStatus(medplum)
        .then(setStatus)
        .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  const make = () =>
    run(async () => {
      setStatus(await startBackup(medplum));
      countUse('settings.backup');
    });

  if (hidden || (!status && !error)) {
    return null;
  }
  return (
    <SettingsSection
      title="Backup"
      description="One encrypted file with everything on this server: every household’s records and documents, sign-ins, portal connections and settings. Only you see this, because you run the server."
    >
      {status && !status.passphraseSetAt && (
        <Text size="sm">You’ll choose a passphrase first. Only it can open your backups.</Text>
      )}
      {status?.state === 'failed' && (
        <Alert color="red">
          The backup didn’t finish, and nothing was kept. The server may be out of disk space.{' '}
          <Code>docker compose logs backup</Code> says why.
        </Alert>
      )}
      {making && (
        <Group gap="sm" role="status">
          <Loader size="sm" />
          <Text size="sm">Making and checking the backup… You can leave this page.</Text>
        </Group>
      )}
      {status?.state === 'ready' && (
        <Alert color="green" title={`Backup ready (${sizeText(status.size)})`}>
          <Text size="sm">
            Download it by {timeText(status.until)}, when it’s deleted from the server. Keep it on
            another device: if this server breaks, that copy is what you’ll need.
            {status.passphraseSetAt &&
              ` It opens with the passphrase you chose on ${dateText(status.passphraseSetAt)}.`}
          </Text>
        </Alert>
      )}
      {status && !making && (
        <Group>
          {status.state === 'ready' && (
            <Button loading={busy} onClick={() => void run(() => downloadBackup(medplum))}>
              Download
            </Button>
          )}
          <Button
            variant="default"
            disabled={busy}
            onClick={() => {
              if (status.passphraseSetAt) {
                void make();
              } else {
                setChoosing(true);
              }
            }}
          >
            {status.state === 'ready' ? 'Make a new one' : 'Make a backup'}
          </Button>
          {status.passphraseSetAt && (
            <Button
              variant="subtle"
              disabled={busy}
              onClick={() => {
                setChoosing(true);
              }}
            >
              Change passphrase
            </Button>
          )}
        </Group>
      )}
      {choosing && (
        <BackupPassphraseModal
          changing={!!status?.passphraseSetAt}
          onClose={() => {
            setChoosing(false);
          }}
          onSaved={(saved) => {
            const first = !status?.passphraseSetAt;
            setChoosing(false);
            setStatus(saved);
            setChanged(!first);
            // The first one is chosen on the way to a backup, so go on with it.
            if (first) {
              void make();
            }
          }}
        />
      )}
      {changed && status?.state === 'none' && (
        <Alert color="green">
          Passphrase changed. Make a new backup now, so your newest one opens with it.
        </Alert>
      )}
      {status && (
        <Text size="sm" c="dimmed">
          Restoring is done on the computer that runs Boshi. See “Restore” in{' '}
          <Code>deploy/README.md</Code>.
        </Text>
      )}
      {error && <Alert color="red">{error}</Alert>}
    </SettingsSection>
  );
}
