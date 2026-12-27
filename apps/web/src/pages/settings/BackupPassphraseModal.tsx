import {
  Alert,
  Button,
  Checkbox,
  CopyButton,
  Group,
  Paper,
  PasswordInput,
  Stack,
  Text,
} from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState, type SyntheticEvent } from 'react';
import { Modal } from '../../components/Popup.tsx';
import {
  setBackupPassphrase,
  suggestBackupPassphrase,
  type BackupStatus,
} from '../../settings/backup-api.ts';
import { countUse } from '../../settings/usage.ts';

const MIN_LENGTH = 16;

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Please try again.';

interface BackupPassphraseModalProps {
  /** One is already set, so this changes it. */
  changing: boolean;
  onClose: () => void;
  onSaved: (status: BackupStatus) => void;
}

/** Chooses the passphrase that opens backups, and makes sure it is kept somewhere safe. */
export function BackupPassphraseModal({ changing, onClose, onSaved }: BackupPassphraseModalProps) {
  const medplum = useMedplum();
  const [current, setCurrent] = useState('');
  const [typed, setTyped] = useState('');
  const [again, setAgain] = useState('');
  const [suggested, setSuggested] = useState<string>();
  const [kept, setKept] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const passphrase = suggested ?? typed.trim();
  const problems = {
    current: changing && !current ? 'Type the current passphrase.' : undefined,
    typed:
      passphrase.length < MIN_LENGTH ? `Use at least ${String(MIN_LENGTH)} characters.` : undefined,
    again:
      suggested === undefined && again.trim() !== passphrase
        ? 'The two passphrases don’t match.'
        : undefined,
    kept: kept ? undefined : 'Save it first, then tick this.',
  };
  const shown = showErrors ? problems : undefined;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function save(event: SyntheticEvent) {
    event.preventDefault();
    if (Object.values(problems).some(Boolean)) {
      setShowErrors(true);
      return;
    }
    void run(async () => {
      const status = await setBackupPassphrase(medplum, passphrase, current);
      countUse('settings.backup-passphrase');
      onSaved(status);
    });
  }

  return (
    <Modal
      opened
      onClose={onClose}
      title={changing ? 'Change the backup passphrase' : 'Choose a backup passphrase'}
      closeOnClickOutside={false}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      {window.isSecureContext ? (
        <form onSubmit={save} noValidate>
          <Stack>
            <Text size="sm">
              {changing
                ? 'Backups you make from now on open with the new passphrase. Earlier ones still need the old one, so keep both for as long as you keep those files.'
                : 'Your backups are locked with it, and you need it to restore one.'}
            </Text>
            {changing && (
              <PasswordInput
                label="Current passphrase"
                description="Forgot it? Whoever runs the server can set a new one there: see “Back up” in deploy/README.md."
                autoComplete="current-password"
                value={current}
                error={shown?.current}
                disabled={busy}
                onChange={(e) => {
                  setCurrent(e.currentTarget.value);
                }}
              />
            )}
            {suggested === undefined ? (
              <>
                <PasswordInput
                  label="New passphrase"
                  description="At least 16 characters. Five or six random words work well. Don’t reuse a password."
                  autoComplete="new-password"
                  value={typed}
                  error={shown?.typed}
                  disabled={busy}
                  onChange={(e) => {
                    setTyped(e.currentTarget.value);
                  }}
                />
                <PasswordInput
                  label="Type it again"
                  autoComplete="new-password"
                  value={again}
                  error={shown?.again}
                  disabled={busy}
                  onChange={(e) => {
                    setAgain(e.currentTarget.value);
                  }}
                />
                <Group>
                  <Button
                    variant="default"
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        setSuggested(await suggestBackupPassphrase(medplum));
                      })
                    }
                  >
                    Make one for me
                  </Button>
                </Group>
              </>
            ) : (
              <div>
                <Text size="sm" fw={600} mb={4}>
                  Your new passphrase
                </Text>
                <Paper withBorder p="sm">
                  <Text ff="monospace" style={{ overflowWrap: 'anywhere' }}>
                    {suggested}
                  </Text>
                </Paper>
                <Group mt="xs">
                  <CopyButton value={suggested}>
                    {({ copied, copy }) => (
                      <Button variant="default" size="xs" onClick={copy}>
                        {copied ? 'Copied' : 'Copy'}
                      </Button>
                    )}
                  </CopyButton>
                  <Button
                    variant="default"
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      setSuggested(undefined);
                    }}
                  >
                    Type my own
                  </Button>
                </Group>
              </div>
            )}
            <Alert color="yellow" title="Save it now">
              <Text size="sm">
                Put it in a password manager or write it on paper, and not only on the server. If
                it’s lost, nobody can open your backups, not even the people who make Boshi.
              </Text>
            </Alert>
            <Checkbox
              label="I’ve saved it somewhere safe"
              checked={kept}
              error={shown?.kept}
              disabled={busy}
              onChange={(e) => {
                setKept(e.currentTarget.checked);
              }}
            />
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" loading={busy}>
                {changing ? 'Change passphrase' : 'Save and make a backup'}
              </Button>
            </Group>
          </Stack>
        </form>
      ) : (
        <Text>
          This page isn’t on a secure address, so others on your network could see the passphrase.
          Open Boshi at its https address, or on the server itself, and try again. “HTTPS” in
          deploy/README.md says how to set that up.
        </Text>
      )}
    </Modal>
  );
}
