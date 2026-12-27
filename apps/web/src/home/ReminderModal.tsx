import { Button, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import type { Task } from '@medplum/fhirtypes';
import { useMedplum, useMedplumProfile } from '@medplum/react-hooks';
import { Modal } from '../components/Popup.tsx';
import { profileReference } from './profile.ts';
import { useState } from 'react';
import { parseTypedDate } from '../household.ts';
import { countUse } from '../settings/usage.ts';
import { MemberPicker } from './MemberPicker.tsx';
import {
  buildReminder,
  emptyReminder,
  REPEAT_OPTIONS,
  reminderRepeats,
  reminderToInput,
  validateReminder,
  type ReminderInput,
  type Repeat,
} from './reminders.ts';

interface ReminderModalProps {
  opened: boolean;
  onClose: () => void;
  onSaved: () => void;
  reminder?: Task | undefined;
  defaultPatientId?: string | undefined;
}

/** Add or change a reminder, or remove it. */
export function ReminderModal(props: ReminderModalProps) {
  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title={props.reminder ? 'Change reminder' : 'Add reminder'}
    >
      {props.opened && <ReminderForm {...props} />}
    </Modal>
  );
}

function ReminderForm({ onClose, onSaved, reminder, defaultPatientId }: ReminderModalProps) {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  const [input, setInput] = useState<ReminderInput>(() =>
    reminder ? reminderToInput(reminder) : emptyReminder(defaultPatientId),
  );
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove'>();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const error = validateReminder(input);
  const whatError = input.description.trim()
    ? undefined
    : 'Add what to remember, e.g. Refill inhaler.';
  // The due date is optional, except that a repeating reminder needs a first one.
  const dueRequired = input.repeats !== '';
  const dueError =
    dueRequired && !input.due ? 'A repeating reminder needs a first due date.' : undefined;
  const set = (patch: Partial<ReminderInput>) => {
    setInput((prev) => ({ ...prev, ...patch }));
  };

  async function run(kind: 'save' | 'remove', action: () => Promise<unknown>, message: string) {
    setBusy(kind);
    try {
      await action();
      if (kind === 'save' && !reminder) {
        countUse('add.reminder');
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
    const task = buildReminder(input, profileReference(profile), reminder);
    void run(
      'save',
      () => (reminder ? medplum.updateResource(task) : medplum.createResource(task)),
      reminder ? 'Reminder updated.' : 'Reminder added.',
    );
  }

  if (reminder && confirmRemove) {
    return (
      <Stack>
        <Text size="sm">
          Remove "{reminder.description ?? 'this reminder'}"? It will come off your family's list
          {reminderRepeats(reminder) ? ' and stop repeating' : ''}.
        </Text>
        <Group justify="flex-end">
          <Button
            variant="default"
            disabled={busy === 'remove'}
            onClick={() => {
              setConfirmRemove(false);
            }}
          >
            Keep it
          </Button>
          <Button
            color="red"
            loading={busy === 'remove'}
            onClick={() =>
              void run(
                'remove',
                // Kept as cancelled (no longer needed) rather than deleted, so it stays in history.
                () => medplum.updateResource<Task>({ ...reminder, status: 'cancelled' }),
                'Reminder removed.',
              )
            }
          >
            Remove
          </Button>
        </Group>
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
        error={showErrors && !input.patientId ? 'Choose who the reminder is for.' : undefined}
      />
      <TextInput
        label="Remind me to"
        placeholder="e.g. Refill inhaler"
        withAsterisk
        value={input.description}
        onChange={(e) => {
          set({ description: e.currentTarget.value });
        }}
        error={showErrors ? whatError : undefined}
      />
      <DateInput
        label={dueRequired ? 'Due' : 'Due (optional)'}
        withAsterisk={dueRequired}
        placeholder="MM/DD/YYYY"
        valueFormat="MMM D, YYYY"
        dateParser={parseTypedDate}
        clearable
        value={input.due || null}
        onChange={(d) => {
          set({ due: d ?? '' });
        }}
        error={showErrors ? dueError : undefined}
      />
      <Select
        label="Repeats (optional)"
        placeholder="Doesn't repeat"
        clearable
        data={REPEAT_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
        value={input.repeats || null}
        onChange={(v) => {
          set({ repeats: (v ?? '') as Repeat | '' });
        }}
      />
      <Group justify={reminder ? 'space-between' : 'flex-end'}>
        {reminder && (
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
            Cancel
          </Button>
          <Button loading={busy === 'save'} onClick={save}>
            Save
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}
