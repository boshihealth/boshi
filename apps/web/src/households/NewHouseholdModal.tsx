import {
  Alert,
  Button,
  Group,
  PasswordInput,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from '../components/Popup.tsx';
import { validateHouseholdName } from '../household.ts';
import { UsageDataSwitch } from '../settings/UsageDataDetails.tsx';
import { flushUsage } from '../settings/usage.ts';
import { ForOtherForm } from './ForOtherForm.tsx';
import { createHousehold } from './linked.ts';
import { openWithPassword } from './open-with-password.ts';

interface NewHouseholdModalProps {
  /** Whether they may also add one for someone else: only whoever runs the server. */
  forOthers?: boolean;
  onClose: () => void;
}

/** Starts another household on this server. Mount it only while it is open. */
export function NewHouseholdModal({ forOthers = false, onClose }: NewHouseholdModalProps) {
  const [who, setWho] = useState('me');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      opened
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      title="Add new household"
      centered
    >
      <Stack>
        {forOthers && (
          <SegmentedControl
            aria-label="Who is it for?"
            fullWidth
            value={who}
            disabled={busy}
            data={[
              { value: 'me', label: 'For me' },
              { value: 'other', label: 'For someone else' },
            ]}
            onChange={setWho}
          />
        )}
        {who === 'me' ? (
          <ForMeForm onBusy={setBusy} onClose={onClose} />
        ) : (
          <ForOtherForm onBusy={setBusy} onClose={onClose} />
        )}
      </Stack>
    </Modal>
  );
}

interface ForMeFormProps {
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}

/**
 * One for the signed-in person, which is then opened. The password is for signing in to it: Medplum
 * can't move a login between households.
 */
function ForMeForm({ onBusy, onClose }: ForMeFormProps) {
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
    onBusy(true);
    setError(undefined);
    let id = createdId;
    try {
      if (!id) {
        id = (await createHousehold(medplum, { name: name.trim(), usageData })).householdId;
        setCreatedId(id);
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
      onBusy(false);
    }
  }

  return (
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
  );
}
