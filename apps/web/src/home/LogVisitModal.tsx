import { Button, Group, Stack } from '@mantine/core';
import { useState } from 'react';
import { Modal } from '../components/Popup.tsx';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';
import { VisitForm } from '../pages/summary/VisitForms.tsx';
import { MemberPicker } from './MemberPicker.tsx';

interface LogVisitModalProps {
  /** Chosen already when the household has one member. */
  defaultPatientId?: string | undefined;
  onClose: () => void;
}

/**
 * Home's shortcut to add a visit: asks who it was for (one tap), then opens the same form as the
 * member's Summary, so a visit added here shows there.
 */
export function LogVisitModal({ defaultPatientId, onClose }: LogVisitModalProps) {
  const { members } = useMembers();
  const [patientId, setPatientId] = useState(defaultPatientId);
  const patient = members?.find((m) => m.id === patientId);

  if (patient) {
    return (
      <VisitForm
        patient={patient}
        firstName={patient.name?.[0]?.given?.[0] ?? memberDisplayName(patient)}
        onClose={onClose}
        onSaved={onClose}
      />
    );
  }
  return (
    <Modal opened onClose={onClose} title="Add visit">
      <Stack>
        <MemberPicker label="Who was the visit for?" value="" onChange={setPatientId} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
