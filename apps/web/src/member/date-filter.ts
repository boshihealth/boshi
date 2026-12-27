import { toDateString } from '../home/dates.ts';

/** The choices in the date filter on Documents and on Labs & Logs. */
export const DATE_PRESETS = [
  { value: 'any', label: 'Any time' },
  { value: '3m', label: 'Last 3 months', months: 3 },
  { value: '1y', label: 'Last year', months: 12 },
  { value: '5y', label: 'Last 5 years', months: 60 },
  { value: 'custom', label: 'Choose dates' },
] as const;

export type DatePreset = (typeof DATE_PRESETS)[number]['value'];

export interface DateFilter {
  preset: DatePreset;
  /** For "Choose dates": YYYY-MM-DD, or empty to leave that end open. */
  from: string;
  to: string;
}

export const ANY_TIME: DateFilter = { preset: 'any', from: '', to: '' };

/** Calendar days (YYYY-MM-DD) on this device, both included. A missing end is open. */
export interface DateRange {
  from?: string;
  to?: string;
}

/** What is wrong with the chosen dates, in plain words. */
export function dateFilterProblem(filter: DateFilter): string | undefined {
  return filter.preset === 'custom' && filter.from && filter.to && filter.from > filter.to
    ? '“From” is after “To”, so every date is shown.'
    : undefined;
}

/** The days to show; undefined when there is nothing to filter by. */
export function dateRangeOf(filter: DateFilter, today = new Date()): DateRange | undefined {
  if (filter.preset === 'custom') {
    if ((!filter.from && !filter.to) || dateFilterProblem(filter)) {
      return undefined;
    }
    return {
      ...(filter.from ? { from: filter.from } : {}),
      ...(filter.to ? { to: filter.to } : {}),
    };
  }
  const preset = DATE_PRESETS.find((p) => p.value === filter.preset);
  return preset && 'months' in preset
    ? { from: toDateString(monthsBefore(today, preset.months)), to: toDateString(today) }
    : undefined;
}

/** The same day some months earlier, or that month's last day if it is shorter. */
function monthsBefore(date: Date, months: number): Date {
  const lastDay = new Date(date.getFullYear(), date.getMonth() - months + 1, 0);
  return new Date(
    lastDay.getFullYear(),
    lastDay.getMonth(),
    Math.min(date.getDate(), lastDay.getDate()),
  );
}

/**
 * The first and last day a FHIR date can mean: "2024" is the whole year. A date-time is the day it
 * falls on here, which is the day the app shows for it. Undefined if it can't be read as a date.
 */
export function daysOf(date: string | undefined): { first: string; last: string } | undefined {
  if (!date) {
    return undefined;
  }
  const partial = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(date);
  if (partial) {
    const [, year = '', month, day] = partial;
    return {
      first: `${year}-${month ?? '01'}-${day ?? '01'}`,
      // Days are only compared as text, so a 31st that doesn't exist does no harm.
      last: `${year}-${month ?? '12'}-${day ?? '31'}`,
    };
  }
  const time = Date.parse(date);
  if (Number.isNaN(time)) {
    return undefined;
  }
  const day = toDateString(new Date(time));
  return { first: day, last: day };
}

/** Whether any day the date can mean is in the range. */
function isInRange(days: { first: string; last: string }, range: DateRange): boolean {
  return (!range.from || days.last >= range.from) && (!range.to || days.first <= range.to);
}

/** The items to show for a range, and how many were left out only because they have no date. */
export function filterByDate<T>(
  items: readonly T[],
  range: DateRange | undefined,
  dateOf: (item: T) => string | undefined,
): { shown: T[]; undated: number } {
  if (!range) {
    return { shown: [...items], undated: 0 };
  }
  let undated = 0;
  const shown = items.filter((item) => {
    const days = daysOf(dateOf(item));
    if (!days) {
      undated += 1;
      return false;
    }
    return isInRange(days, range);
  });
  return { shown, undated };
}
