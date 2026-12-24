import { describe, expect, it } from 'vitest';
import {
  buildReminder,
  completeReminder,
  nextDue,
  recentlyCompleted,
  reminderToInput,
  reopenReminder,
  sortOpen,
  validateReminder,
  type ReminderInput,
} from './reminders.ts';

const input = (patch: Partial<ReminderInput> = {}): ReminderInput => ({
  patientId: 'hana',
  description: 'Refill albuterol inhaler',
  due: '2026-12-26',
  repeats: '',
  ...patch,
});
const now = new Date('2026-12-23T12:00:00');

describe('reminders', () => {
  it('builds a Task for the member, due by the date', () => {
    const task = buildReminder(input(), { reference: 'Patient/mom' }, undefined, now);
    expect(task).toMatchObject({
      resourceType: 'Task',
      status: 'requested',
      intent: 'plan',
      code: {
        coding: [{ system: 'https://boshihealth.com/fhir/CodeSystem/task', code: 'reminder' }],
      },
      for: { reference: 'Patient/hana' },
      description: 'Refill albuterol inhaler',
      restriction: { period: { end: '2026-12-26' } },
      requester: { reference: 'Patient/mom' },
    });
    expect(task.extension).toBeUndefined();
    expect(reminderToInput(task)).toEqual(input());
  });

  it('stores how often it repeats, and clears it again', () => {
    const weekly = buildReminder(input({ repeats: 'weekly' }));
    expect(reminderToInput(weekly).repeats).toBe('weekly');
    const once = buildReminder(input({ due: '' }), undefined, { ...weekly, id: 't1' });
    expect(once.id).toBe('t1');
    expect(once.extension).toBeUndefined();
    expect(once.restriction?.period).toBeUndefined();
  });

  it('needs a due date to repeat', () => {
    expect(validateReminder(input({ repeats: 'daily', due: '' }))).toMatch(/due date/);
    expect(validateReminder(input({ description: '' }))).toMatch(/what to remember/);
  });

  it('works out the next due date, keeping month ends', () => {
    expect(nextDue('2026-12-31', 'daily')).toBe('2027-01-01');
    expect(nextDue('2026-12-26', 'weekly')).toBe('2027-01-02');
    expect(nextDue('2027-01-31', 'monthly')).toBe('2027-02-28');
    expect(nextDue('2028-02-29', 'yearly')).toBe('2029-02-28');
  });

  it('completes a one-off reminder', () => {
    const { done, next } = completeReminder({ ...buildReminder(input()), id: 't1' }, now);
    expect(done.status).toBe('completed');
    expect(done.executionPeriod?.end).toBe(now.toISOString());
    expect(next).toBeUndefined();
    expect(reopenReminder(done)).toMatchObject({ status: 'requested' });
    expect(reopenReminder(done).executionPeriod).toBeUndefined();
  });

  it('creates the next one when a repeating reminder is ticked off, skipping missed days', () => {
    const task = { ...buildReminder(input({ repeats: 'daily', due: '2026-12-20' })), id: 't1' };
    const { next } = completeReminder(task, now);
    expect(next?.id).toBeUndefined();
    expect(next?.status).toBe('requested');
    expect(next?.restriction?.period?.end).toBe('2026-12-23');
    expect(reminderToInput(next ?? task).repeats).toBe('daily');
  });

  it('sorts open ones by due date and lists recent completions', () => {
    const a = { ...buildReminder(input({ due: '2026-12-30' })), id: 'a' };
    const b = { ...buildReminder(input({ due: '' })), id: 'b' };
    const c = { ...buildReminder(input({ due: '2026-12-21' })), id: 'c' };
    const done = completeReminder({ ...a, id: 'd' }, now).done;
    expect(sortOpen([a, b, c, done]).map((t) => t.id)).toEqual(['c', 'a', 'b']);
    expect(recentlyCompleted([a, done], now).map((t) => t.id)).toEqual(['d']);
    expect(recentlyCompleted([done], new Date('2027-01-10'))).toEqual([]);
  });
});
