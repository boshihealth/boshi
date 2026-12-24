import { Button, Group, Modal, Stack } from '@mantine/core';
import { useState } from 'react';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';
import { DentalVisitForm, TherapyVisitForm } from '../pages/summary/VisitForms.tsx';
import { MemberPicker } from './MemberPicker.tsx';

export type VisitFormKind = 'dental' | 'therapy';

const TITLES: Record<VisitFormKind, string> = {
  dental: 'Log dental visit',
  therapy: 'Log therapy visit',
};

interface LogVisitModalProps {
  form: VisitFormKind;
  /** Chosen already when the household has one member. */
  defaultPatientId?: string | undefined;
  onClose: () => void;
}

/**
 * Home's shortcut to log a visit: asks who it was for (one tap), then opens the same form as the
 * member's Summary, so a visit logged here shows there.
 */
export function LogVisitModal({ form, defaultPatientId, onClose }: LogVisitModalProps) {
  const { members } = useMembers();
  const [patientId, setPatientId] = useState(defaultPatientId);
  const patient = members?.find((m) => m.id === patientId);

  if (patient) {
    const props = {
      patient,
      firstName: patient.name?.[0]?.given?.[0] ?? memberDisplayName(patient),
      onClose,
      onSaved: onClose,
    };
    return form === 'dental' ? <DentalVisitForm {...props} /> : <TherapyVisitForm {...props} />;
  }
  return (
    <Modal opened onClose={onClose} title={TITLES[form]}>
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
