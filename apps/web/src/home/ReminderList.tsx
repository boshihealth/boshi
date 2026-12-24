import { Button, Card, Checkbox, Group, Stack, Text, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { Task } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { IconBellPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';
import { surfaces } from '../theme.ts';
import { daysFromToday, formatDay, parseDateString } from './dates.ts';
import {
  completeReminder,
  isOpen,
  recentlyCompleted,
  reminderDue,
  reminderPatientId,
  reminderRepeats,
  reopenReminder,
  repeatLabel,
  sortOpen,
} from './reminders.ts';
import { SectionTitle } from './SectionTitle.tsx';

interface ReminderListProps {
  reminders: readonly Task[];
  onAdd: () => void;
  onOpen: (task: Task) => void;
  onChanged: () => void;
}

/** Reminders across the family: open ones to tick off, and those ticked off lately, struck through. */
export function ReminderList({ reminders, onAdd, onOpen, onChanged }: ReminderListProps) {
  const open = sortOpen(reminders);
  const done = recentlyCompleted(reminders);
  const rows = [...open, ...done];
  return (
    <Stack gap="sm">
      <SectionTitle
        title="Reminders"
        aside={open.length > 0 ? `${String(open.length)} to do` : undefined}
      />
      <Card p={0}>
        {rows.length === 0 && (
          <Text c="dimmed" size="sm" p="lg">
            No reminders. Add things like refills, forms to send or shots to book.
          </Text>
        )}
        {rows.map((t, i) => (
          <ReminderRow key={t.id} task={t} first={i === 0} onOpen={onOpen} onChanged={onChanged} />
        ))}
      </Card>
      <Group>
        <Button
          variant="light"
          radius="xl"
          leftSection={<IconBellPlus size={18} />}
          onClick={onAdd}
        >
          Add reminder
        </Button>
      </Group>
    </Stack>
  );
}

function ReminderRow({
  task,
  first,
  onOpen,
  onChanged,
}: {
  task: Task;
  first: boolean;
  onOpen: (task: Task) => void;
  onChanged: () => void;
}) {
  const medplum = useMedplum();
  const { members } = useMembers();
  const [busy, setBusy] = useState(false);
  const patient = members?.find((m) => m.id === reminderPatientId(task));
  const name = patient ? memberDisplayName(patient).split(' ')[0] : undefined;
  const open = isOpen(task);
  const due = reminderDue(task);
  const dueDate = due ? parseDateString(due) : undefined;
  const repeats = reminderRepeats(task);
  const overdue = open && dueDate !== undefined && daysFromToday(dueDate) < 0;

  const detail = open
    ? [dueDate ? dueLabel(dueDate, overdue) : undefined, repeats ? repeatLabel(repeats) : undefined]
        .filter(Boolean)
        .join(' · ')
    : doneLabel(task.executionPeriod?.end ?? task.meta?.lastUpdated);

  async function toggle() {
    setBusy(true);
    try {
      if (open) {
        const { done, next } = completeReminder(task);
        await medplum.updateResource(done);
        if (next) {
          await medplum.createResource(next);
        }
      } else {
        await medplum.updateResource(reopenReminder(task));
      }
      onChanged();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Could not update this reminder.',
      });
    } finally {
      setBusy(false);
    }
  }

  const label = `${name ? `${name}: ` : ''}${task.description ?? 'Reminder'}`;
  return (
    <Group
      wrap="nowrap"
      align="flex-start"
      gap="md"
      px="lg"
      py="md"
      style={{ borderTop: first ? undefined : `1px solid ${surfaces.border}` }}
    >
      <Checkbox
        mt={3}
        radius="xl"
        size="md"
        checked={!open}
        disabled={busy}
        aria-label={open ? `Mark done: ${label}` : `Mark not done: ${label}`}
        onChange={() => void toggle()}
      />
      <UnstyledButton
        style={{ flex: 1, minWidth: 0 }}
        onClick={() => {
          onOpen(task);
        }}
      >
        <Text fw={600} td={open ? undefined : 'line-through'} c={open ? undefined : 'dimmed'}>
          {label}
        </Text>
        {detail && (
          <Text size="sm" c={overdue ? 'bark.7' : 'dimmed'} fw={overdue ? 600 : undefined}>
            {detail}
          </Text>
        )}
      </UnstyledButton>
    </Group>
  );
}

/** "Done today", "Done yesterday" or "Done Dec 20". */
function doneLabel(when: string | undefined): string {
  if (!when) {
    return 'Done';
  }
  const date = new Date(when);
  const days = daysFromToday(date);
  if (days === 0) {
    return 'Done today';
  }
  if (days === -1) {
    return 'Done yesterday';
  }
  return `Done ${formatDay(date)}`;
}

/** "Due today", "Due tomorrow", "Due Dec 26" or "Was due Dec 20". */
function dueLabel(date: Date, overdue: boolean): string {
  const day = formatDay(date);
  const relative = ['Today', 'Tomorrow', 'Yesterday'].includes(day) ? day.toLowerCase() : day;
  return `${overdue ? 'Was due' : 'Due'} ${relative}`;
}
