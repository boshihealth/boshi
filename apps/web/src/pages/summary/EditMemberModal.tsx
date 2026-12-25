import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useState, type SyntheticEvent } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { applyMemberInput, memberInputOf, type MemberInput } from '../../household.ts';
import { householdNames, myPatientId, syncMyDetails } from '../../households/linked.ts';
import { MemberFields } from '../MemberFields.tsx';

interface EditMemberModalProps {
  member: Patient;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Edits a family member's name and birth date. Editing yourself also updates you in your other
 * households (linked profiles); someone else's record stays in this household.
 */
export function EditMemberModal({ member, onClose, onSaved }: EditMemberModalProps) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const [value, setValue] = useState<MemberInput>(() => memberInputOf(member));
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const isMe = !!member.id && member.id === myPatientId(medplum);

  async function save(event: SyntheticEvent) {
    event.preventDefault();
    if (!value.firstName.trim()) {
      setNameError('Add their first name.');
      return;
    }
    setNameError(undefined);
    setError(undefined);
    setSaving(true);
    try {
      const fresh = await medplum.readResource('Patient', member.id ?? '', { cache: 'no-cache' });
      await medplum.updateResource(applyMemberInput(fresh, value));
    } catch {
      setError('We couldn’t save this. Check your connection and try again.');
      setSaving(false);
      return;
    }
    if (isMe) {
      try {
        const updated = await syncMyDetails(medplum);
        notifications.show({
          message:
            updated.length > 0 ? `Saved. Also updated in ${householdNames(updated)}.` : 'Saved.',
        });
      } catch {
        notifications.show({
          color: 'yellow',
          message:
            'Saved here, but your other households couldn’t be updated right now. Save again later to update them.',
        });
      }
    } else {
      notifications.show({ message: 'Saved.' });
    }
    onSaved();
  }

  return (
    <Modal opened onClose={onClose} title="Edit details" fullScreen={phone} size="lg">
      <form onSubmit={(e) => void save(e)}>
        <Stack>
          <MemberFields value={value} onChange={setValue} error={nameError} />
          {isMe && (
            <Text size="sm" c="dimmed">
              This is you. If you’re in other households, they get the change too.
            </Text>
          )}
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
