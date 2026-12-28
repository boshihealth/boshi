import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from '../components/Popup.tsx';
import { deleteHousehold } from './manage-household.ts';

/** Asks for the household's name to be typed, because this can't be undone. Mount while open. */
export function DeleteHouseholdModal({ onClose }: { onClose: () => void }) {
  const medplum = useMedplum();
  const navigate = useNavigate();
  // Kept: once it is deleted, another household may be open.
  const [name] = useState(() => (medplum.getProject()?.name ?? '').trim());
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const matches = !!name && typed.trim().toLowerCase() === name.toLowerCase();

  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      const done = await deleteHousehold(medplum, typed.trim());
      notifications.show({
        message: done
          ? `${name} was deleted.`
          : `${name} is being deleted. The server finishes by itself.`,
      });
      onClose();
      void navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  }

  return (
    <Modal
      opened
      // Stays open while it runs, so the result is always seen.
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      title={`Delete ${name}?`}
      centered
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (matches && !busy) {
            void run();
          }
        }}
      >
        <Stack>
          <Text size="sm">
            This deletes the whole household from Boshi for good: every family member, all records
            and documents, and its portal connections. Everyone loses access, and logins used only
            here are deleted. Nothing changes at any hospital or clinic.
          </Text>
          <Text size="sm">
            <b>It can’t be undone.</b> Export the records first if you may want them again. Backups
            and exports made earlier still have them.
          </Text>
          <TextInput
            label={`Type ${name} to confirm`}
            autoComplete="off"
            value={typed}
            disabled={busy}
            onChange={(e) => {
              setTyped(e.currentTarget.value);
            }}
          />
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" color="red" disabled={!matches} loading={busy}>
              Delete for good
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
