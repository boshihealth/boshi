import { Button, Group, Stack } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { Modal } from '../components/Popup.tsx';
import { buildMemberPatient, emptyMember, validateMember, type MemberInput } from '../household.ts';
import { countUse } from '../settings/usage.ts';
import { MemberFields } from './MemberFields.tsx';

interface AddMemberModalProps {
  opened: boolean;
  onClose: () => void;
  onAdded: () => void;
}

/** Adds someone to the family, from Home or Settings. */
export function AddMemberModal({ opened, onClose, onAdded }: AddMemberModalProps) {
  const medplum = useMedplum();
  const [member, setMember] = useState<MemberInput>(emptyMember());
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const error = validateMember(member);

  async function save() {
    if (error) {
      setShowError(true);
      return;
    }
    setBusy(true);
    try {
      await medplum.createResource(buildMemberPatient(member));
      countUse('add.family-member');
      notifications.show({ message: `${member.firstName.trim()} was added.` });
      setMember(emptyMember());
      setShowError(false);
      onAdded();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Could not add this member.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title="Add a family member">
      <Stack>
        <MemberFields value={member} onChange={setMember} error={showError ? error : undefined} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            Add
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
