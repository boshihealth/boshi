import { Alert, Button, Group, PasswordInput, Stack, Text, TextInput } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from '../components/Popup.tsx';
import { validateHouseholdName } from '../household.ts';
import { UsageDataSwitch } from '../settings/UsageDataDetails.tsx';
import { flushUsage } from '../settings/usage.ts';
import { createHousehold } from './linked.ts';
import { openWithPassword } from './open-with-password.ts';

interface NewHouseholdModalProps {
  /** It exists now, even if opening it then didn't work. */
  onCreated: () => void;
  onClose: () => void;
}

/**
 * Starts another household on this server, then opens it. Mount it only while it is open. The
 * password is for signing in to the new one: Medplum can't move a login between households.
 */
export function NewHouseholdModal({ onCreated, onClose }: NewHouseholdModalProps) {
  const medplum = useMedplum();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [usageData, setUsageData] = useState(true);
  const [password, setPassword] = useState('');
  // Kept after it is made, so a mistyped password doesn't make a second one.
  const [createdId, setCreatedId] = useState<string>();
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const nameError = validateHouseholdName(name);
  const passwordError = password ? undefined : 'Enter your password.';

  async function run() {
    if (nameError ?? passwordError) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setError(undefined);
    let id = createdId;
    try {
      if (!id) {
        id = (await createHousehold(medplum, { name: name.trim(), usageData })).householdId;
        setCreatedId(id);
        onCreated();
      }
      await flushUsage(medplum);
      await openWithPassword(medplum, password, id);
      onClose();
      void navigate('/');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong.';
      setError(
        !id
          ? message
          : /invalid/i.test(message)
            ? `${name.trim()} is ready, but that password didn’t work. Please try again.`
            : `${name.trim()} is ready, but it couldn’t be opened. Please try again.`,
      );
      setBusy(false);
    }
  }

  return (
    <Modal
      opened
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      title="Create another household"
      centered
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <Stack>
          <Text size="sm">
            You’ll be its admin and first member, with the same name and birth date as here. Health
            records aren’t copied, and only people you invite there can see it.
          </Text>
          <TextInput
            label="Household name"
            withAsterisk
            value={name}
            disabled={busy || !!createdId}
            error={showErrors ? nameError : undefined}
            onChange={(e) => {
              setName(e.currentTarget.value);
            }}
          />
          {!createdId && <UsageDataSwitch checked={usageData} onChange={setUsageData} />}
          <PasswordInput
            label="Your password"
            description="To open the new household on this device."
            withAsterisk
            autoComplete="current-password"
            value={password}
            disabled={busy}
            error={showErrors ? passwordError : undefined}
            onChange={(e) => {
              setPassword(e.currentTarget.value);
            }}
          />
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {createdId ? 'Open it' : 'Create and open'}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
