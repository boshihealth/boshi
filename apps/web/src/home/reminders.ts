import { REMINDER_REPEATS_EXTENSION_URL, REMINDER_TASK_CODE, sourceUri } from '@boshi/fhir-model';
import type { Task } from '@medplum/fhirtypes';
import type { PersonReference } from './profile.ts';
import { parseDateString, toDateString } from './dates.ts';

/**
 * Reminders on Home, as FHIR Tasks:
 * - `for` = the member's Patient (Task is in Medplum's patient compartment through `for`, so
 *   per-member sharing applies);
 * - `code` = Boshi's "reminder" code, so Home only lists its own reminders;
 * - `description` = what to do; due date = `restriction.period.end` (R4 has no due date field;
 *   this is "by when it should be done");
 * - `status`: requested while open, completed when ticked (with `executionPeriod.end` = when);
 * - how often it repeats is a Boshi extension (daily, weekly, monthly, yearly). Ticking off a
 *   repeating reminder completes it and creates the next one, so the history stays.
 */

export const REPEAT_OPTIONS = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'yearly', label: 'Every year' },
] as const;
export type Repeat = (typeof REPEAT_OPTIONS)[number]['value'];

export interface ReminderInput {
  patientId: string;
  description: string;
  /** "YYYY-MM-DD", or empty for no due date. */
  due: string;
  repeats: Repeat | '';
}

export function emptyReminder(patientId = ''): ReminderInput {
  return { patientId, description: '', due: '', repeats: '' };
}

export function validateReminder(input: ReminderInput): string | undefined {
  if (!input.patientId) {
    return 'Choose who the reminder is for.';
  }
  if (!input.description.trim()) {
    return 'Add what to remember, e.g. Refill inhaler.';
  }
  if (input.repeats && !input.due) {
    return 'A repeating reminder needs a first due date.';
  }
  return undefined;
}

const isRepeat = (value: unknown): value is Repeat => REPEAT_OPTIONS.some((o) => o.value === value);

/** Builds the Task. Pass `existing` when editing to keep its id, status and history. */
export function buildReminder(
  input: ReminderInput,
  requester?: PersonReference,
  existing?: Task,
  now = new Date(),
): Task {
  const otherExtensions = (existing?.extension ?? []).filter(
    (e) => e.url !== REMINDER_REPEATS_EXTENSION_URL,
  );
  const extension = [
    ...otherExtensions,
    ...(input.repeats ? [{ url: REMINDER_REPEATS_EXTENSION_URL, valueCode: input.repeats }] : []),
  ];
  const task: Task = {
    ...existing,
    resourceType: 'Task',
    meta: existing?.meta ?? { source: sourceUri('manual') },
    status: existing?.status ?? 'requested',
    intent: existing?.intent ?? 'plan',
    code: { coding: [REMINDER_TASK_CODE] },
    description: input.description.trim(),
    for: { reference: `Patient/${input.patientId}` },
    authoredOn: existing?.authoredOn ?? now.toISOString(),
    ...(requester && !existing?.requester ? { requester } : {}),
  };
  if (extension.length > 0) {
    task.extension = extension;
  } else {
    delete task.extension;
  }
  if (input.due) {
    task.restriction = { ...existing?.restriction, period: { end: input.due } };
  } else if (task.restriction) {
    const rest = { ...task.restriction };
    delete rest.period;
    task.restriction = rest;
  }
  return task;
}

export function reminderToInput(task: Task): ReminderInput {
  return {
    patientId: reminderPatientId(task) ?? '',
    description: task.description ?? '',
    due: reminderDue(task) ?? '',
    repeats: reminderRepeats(task) ?? '',
  };
}

export function reminderPatientId(task: Task): string | undefined {
  const ref = task.for?.reference;
  return ref?.startsWith('Patient/') ? ref.slice('Patient/'.length) : undefined;
}

/** "YYYY-MM-DD" due date, if any. */
export function reminderDue(task: Task): string | undefined {
  return task.restriction?.period?.end?.slice(0, 10);
}

export function reminderRepeats(task: Task): Repeat | undefined {
  const code = task.extension?.find((e) => e.url === REMINDER_REPEATS_EXTENSION_URL)?.valueCode;
  return isRepeat(code) ? code : undefined;
}

export function repeatLabel(repeat: Repeat): string {
  return REPEAT_OPTIONS.find((o) => o.value === repeat)?.label ?? '';
}

export function isOpen(task: Task): boolean {
  return task.status === 'requested' || task.status === 'accepted' || task.status === 'in-progress';
}

/** The due date after this one, for a repeating reminder. Month ends stay at the month's end. */
export function nextDue(due: string, repeat: Repeat): string {
  const date = parseDateString(due);
  if (!date) {
    return due;
  }
  const day = date.getDate();
  if (repeat === 'daily') {
    date.setDate(day + 1);
  } else if (repeat === 'weekly') {
    date.setDate(day + 7);
  } else {
    const months = repeat === 'monthly' ? 1 : 12;
    const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(day, lastDay));
    return toDateString(target);
  }
  return toDateString(date);
}

/**
 * Ticks a reminder off. Returns the completed Task and, for a repeating one, the next Task to
 * create (due after the old due date, or after today if it was overdue by more than one cycle).
 */
export function completeReminder(task: Task, now = new Date()): { done: Task; next?: Task } {
  const done: Task = {
    ...task,
    status: 'completed',
    executionPeriod: { ...task.executionPeriod, end: now.toISOString() },
  };
  const repeat = reminderRepeats(task);
  const due = reminderDue(task);
  if (!repeat || !due) {
    return { done };
  }
  const today = toDateString(now);
  let next = nextDue(due, repeat);
  while (next < today) {
    next = nextDue(next, repeat);
  }
  const fresh: Task = { ...task, status: 'requested', restriction: { period: { end: next } } };
  delete fresh.id;
  delete fresh.executionPeriod;
  fresh.meta = { source: task.meta?.source ?? sourceUri('manual') };
  fresh.authoredOn = now.toISOString();
  return { done, next: fresh };
}

/** Puts a ticked reminder back on the list. */
export function reopenReminder(task: Task): Task {
  const reopened: Task = { ...task, status: 'requested' };
  delete reopened.executionPeriod;
  return reopened;
}

/** Open reminders: overdue and soonest first, then those with no due date. */
export function sortOpen(tasks: readonly Task[]): Task[] {
  return tasks
    .filter(isOpen)
    .sort((a, b) => (reminderDue(a) ?? '9999').localeCompare(reminderDue(b) ?? '9999'));
}

/** Reminders ticked off in the last `days` days, most recent first. */
export function recentlyCompleted(tasks: readonly Task[], now = new Date(), days = 3): Task[] {
  const since = now.getTime() - days * 24 * 60 * 60 * 1000;
  const doneAt = (t: Task) => Date.parse(t.executionPeriod?.end ?? t.meta?.lastUpdated ?? '');
  return tasks
    .filter((t) => t.status === 'completed' && doneAt(t) >= since)
    .sort((a, b) => doneAt(b) - doneAt(a));
}
