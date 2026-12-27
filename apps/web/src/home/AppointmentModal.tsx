import { Autocomplete, Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { DateTimePicker } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import type { Appointment, Practitioner } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { Modal } from '../components/Popup.tsx';
import {
  appointmentToInput,
  buildAppointment,
  appointmentTitle,
  emptyAppointment,
  practitionerOptions,
  removeAppointment,
  validateAppointment,
  type AppointmentInput,
} from './appointments.ts';
import { parsePickerDateTime, toPickerDateTime } from './dates.ts';
import { countUse } from '../settings/usage.ts';
import { MemberPicker } from './MemberPicker.tsx';

interface AppointmentModalProps {
  opened: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** The appointment to edit; undefined to add one. */
  appointment?: Appointment | undefined;
  practitioners: readonly Practitioner[];
  defaultPatientId?: string | undefined;
}

/** Add or change an appointment, or remove it (cancelled, or added by mistake). */
export function AppointmentModal(props: AppointmentModalProps) {
  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title={props.appointment ? 'Change appointment' : 'Add appointment'}
    >
      {props.opened && <AppointmentForm {...props} />}
    </Modal>
  );
}

function AppointmentForm({
  onClose,
  onSaved,
  appointment,
  practitioners,
  defaultPatientId,
}: AppointmentModalProps) {
  const medplum = useMedplum();
  const [input, setInput] = useState<AppointmentInput>(() =>
    appointment ? appointmentToInput(appointment) : emptyAppointment(defaultPatientId),
  );
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState<'save' | 'cancelled' | 'mistake'>();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const error = validateAppointment(input);
  const whatError = input.description.trim() ? undefined : "Add what it's for, e.g. Checkup.";
  const set = (patch: Partial<AppointmentInput>) => {
    setInput((prev) => ({ ...prev, ...patch }));
  };

  async function run(
    kind: 'save' | 'cancelled' | 'mistake',
    action: () => Promise<unknown>,
    message: string,
  ) {
    setBusy(kind);
    try {
      await action();
      if (kind === 'save' && !appointment) {
        countUse('add.appointment');
      }
      notifications.show({ color: 'shiso', message });
      onSaved();
      onClose();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Something went wrong. Try again.',
      });
    } finally {
      setBusy(undefined);
    }
  }

  function save() {
    if (error) {
      setShowErrors(true);
      return;
    }
    const resource = buildAppointment(input, practitioners, appointment);
    void run(
      'save',
      () => (appointment ? medplum.updateResource(resource) : medplum.createResource(resource)),
      appointment ? 'Appointment updated.' : 'Appointment added.',
    );
  }

  if (appointment && confirmRemove) {
    const remove = (reason: 'cancelled' | 'mistake') =>
      void run(
        reason,
        () => medplum.updateResource(removeAppointment(appointment, reason)),
        'Appointment removed.',
      );
    return (
      <Stack>
        <Text size="sm">
          Remove "{appointmentTitle(appointment)}" from your family's appointments? Tell us why, so
          the record stays right.
        </Text>
        <Button
          color="red"
          variant="light"
          loading={busy === 'cancelled'}
          disabled={busy === 'mistake'}
          onClick={() => {
            remove('cancelled');
          }}
        >
          It was cancelled
        </Button>
        <Button
          color="red"
          variant="light"
          loading={busy === 'mistake'}
          disabled={busy === 'cancelled'}
          onClick={() => {
            remove('mistake');
          }}
        >
          It was added by mistake
        </Button>
        <Button
          variant="default"
          disabled={busy !== undefined}
          onClick={() => {
            setConfirmRemove(false);
          }}
        >
          Keep it
        </Button>
      </Stack>
    );
  }

  return (
    <Stack>
      <MemberPicker
        value={input.patientId}
        onChange={(patientId) => {
          set({ patientId });
        }}
        error={showErrors && !input.patientId ? 'Choose who the appointment is for.' : undefined}
      />
      <TextInput
        label="What it's for"
        placeholder="e.g. Checkup, Dentist cleaning"
        withAsterisk
        value={input.description}
        onChange={(e) => {
          set({ description: e.currentTarget.value });
        }}
        error={showErrors ? whatError : undefined}
      />
      <DateTimePicker
        label="When"
        withAsterisk
        valueFormat="MMM D, YYYY h:mm A"
        timePickerProps={{ format: '12h' }}
        value={toPickerDateTime(input.start)}
        onChange={(v) => {
          const start = v ? parsePickerDateTime(v) : undefined;
          if (start) {
            set({ start });
          }
        }}
      />
      <Autocomplete
        label="Doctor or provider (optional)"
        placeholder="e.g. Dr. Elena Lin"
        data={practitionerOptions(practitioners)}
        value={input.provider}
        onChange={(provider) => {
          set({ provider });
        }}
      />
      <TextInput
        label="Where (optional)"
        placeholder="e.g. Cedar Grove Pediatrics"
        value={input.place}
        onChange={(e) => {
          set({ place: e.currentTarget.value });
        }}
      />
      <Group justify={appointment ? 'space-between' : 'flex-end'}>
        {appointment && (
          <Button
            variant="subtle"
            color="red"
            onClick={() => {
              setConfirmRemove(true);
            }}
          >
            Remove
          </Button>
        )}
        <Group gap="sm">
          <Button variant="default" onClick={onClose}>
            {appointment ? 'Close' : 'Cancel'}
          </Button>
          <Button loading={busy === 'save'} onClick={save}>
            Save
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}
