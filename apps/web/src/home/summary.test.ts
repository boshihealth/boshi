import { describe, expect, it } from 'vitest';
import { buildAppointment } from './appointments.ts';
import { formatDay, formatDayTime, parsePickerDateTime, toPickerDateTime } from './dates.ts';
import { buildReminder, completeReminder } from './reminders.ts';
import { greeting, weekSummary } from './summary.ts';

const now = new Date('2026-12-23T09:00:00');
const appt = (start: string) =>
  buildAppointment(
    { patientId: 'p', start: new Date(start), description: 'Visit', provider: '', place: '' },
    [],
  );
const reminder = (due: string) =>
  buildReminder({ patientId: 'p', description: 'Do it', due, repeats: '' });

describe('week summary', () => {
  it('counts the coming week', () => {
    const appts = [
      appt('2026-12-24T10:00:00'),
      appt('2026-12-29T10:00:00'),
      appt('2027-01-10T10:00:00'),
    ];
    const reminders = [
      reminder('2026-12-26'),
      reminder(''),
      reminder('2026-12-20'),
      reminder('2027-02-01'),
      completeReminder(reminder('2026-12-24')).done,
    ];
    expect(weekSummary(appts, reminders, now)).toBe(
      '2 appointments and 3 reminders this week across your family.',
    );
    expect(weekSummary(appts.slice(0, 1), [], now)).toBe(
      '1 appointment this week across your family.',
    );
    expect(weekSummary([], [], now)).toBe('Nothing coming up this week.');
  });

  it('greets by time of day', () => {
    expect(greeting(new Date('2026-12-23T08:00:00'))).toBe('Good morning');
    expect(greeting(new Date('2026-12-23T13:00:00'))).toBe('Good afternoon');
    expect(greeting(new Date('2026-12-23T19:00:00'))).toBe('Good evening');
  });
});

describe('dates', () => {
  it('says today and tomorrow, and the date otherwise', () => {
    expect(formatDayTime(new Date('2026-12-23T14:30:00'), now)).toBe('Today, 2:30 PM');
    expect(formatDay(new Date('2026-12-24T08:00:00'), now)).toBe('Tomorrow');
    expect(formatDay(new Date('2026-12-28T08:00:00'), now)).toBe('Dec 28');
    expect(formatDay(new Date('2027-01-04T08:00:00'), now)).toBe('Jan 4, 2027');
  });

  it("round-trips the date picker's format", () => {
    const d = new Date('2026-12-24T10:30:00');
    expect(toPickerDateTime(d)).toBe('2026-12-24 10:30:00');
    expect(parsePickerDateTime('2026-12-24 10:30:00')?.getTime()).toBe(d.getTime());
  });
});
