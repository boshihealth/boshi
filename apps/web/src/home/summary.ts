import type { Appointment, Task } from '@medplum/fhirtypes';
import { toDateString } from './dates.ts';
import { isOpen, reminderDue } from './reminders.ts';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Booked appointments starting from now to a week from now. */
export function appointmentsThisWeek(appts: readonly Appointment[], now = new Date()): number {
  const from = now.getTime();
  const to = from + WEEK_MS;
  return appts.filter((a) => {
    const start = Date.parse(a.start ?? '');
    return a.status === 'booked' && start >= from && start <= to;
  }).length;
}

/** Open reminders due within a week, overdue ones, and ones with no due date. */
export function remindersThisWeek(tasks: readonly Task[], now = new Date()): number {
  const until = toDateString(new Date(now.getTime() + WEEK_MS));
  return tasks.filter((t) => {
    const due = reminderDue(t);
    return isOpen(t) && (!due || due <= until);
  }).length;
}

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

/** "2 appointments and 3 reminders this week", or a calm line when there's nothing. */
export function weekSummary(
  appts: readonly Appointment[],
  tasks: readonly Task[],
  now = new Date(),
): string {
  const a = appointmentsThisWeek(appts, now);
  const r = remindersThisWeek(tasks, now);
  if (a === 0 && r === 0) {
    return 'Nothing coming up this week.';
  }
  const parts = [
    ...(a > 0 ? [plural(a, 'appointment')] : []),
    ...(r > 0 ? [plural(r, 'reminder')] : []),
  ];
  return `${parts.join(' and ')} this week across your family.`;
}

/** "Good morning", "Good afternoon" or "Good evening". */
export function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 12) {
    return 'Good morning';
  }
  if (h < 17) {
    return 'Good afternoon';
  }
  return 'Good evening';
}
