/** Plain date wording used on Home and Logs: "Today", "Tomorrow", "Dec 28", "Dec 24, 2026". */

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Whole days from today to the date (0 = today, 1 = tomorrow, -1 = yesterday), in local time. */
export function daysFromToday(date: Date, now = new Date()): number {
  return Math.round((startOfDay(date).getTime() - startOfDay(now).getTime()) / DAY_MS);
}

/** "Today", "Tomorrow", "Yesterday", "Dec 28" (this year) or "Dec 28, 2027". */
export function formatDay(date: Date, now = new Date()): string {
  const days = daysFromToday(date, now);
  if (days === 0) {
    return 'Today';
  }
  if (days === 1) {
    return 'Tomorrow';
  }
  if (days === -1) {
    return 'Yesterday';
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** "Dec 24, 2026", always with the year. */
export function formatFullDate(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "2:30 PM". */
export function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** "Today, 2:30 PM" or "Dec 28, 2:30 PM". */
export function formatDayTime(date: Date, now = new Date()): string {
  return `${formatDay(date, now)}, ${formatTime(date)}`;
}

/** "YYYY-MM-DD" for a local date. */
export function toDateString(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A local Date for a "YYYY-MM-DD" string (midnight local time, not UTC). */
export function parseDateString(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) {
    return undefined;
  }
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** Mantine's date pickers use "YYYY-MM-DD HH:mm:ss" in local time; this turns it into a Date. */
export function parsePickerDateTime(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(value);
  if (!match) {
    return undefined;
  }
  const [y, mo, d, h, mi] = match.slice(1).map(Number) as [number, number, number, number, number];
  return new Date(y, mo - 1, d, h, mi);
}

/** The reverse of parsePickerDateTime. */
export function toPickerDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${toDateString(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:00`;
}
