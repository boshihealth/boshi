import { describe, expect, it } from 'vitest';
import {
  ANY_TIME,
  dateFilterProblem,
  dateRangeOf,
  filterByDate,
  type DateFilter,
} from './date-filter.ts';

const custom = (from: string, to: string): DateFilter => ({ preset: 'custom', from, to });
const shown = (dates: string[], from: string, to: string) =>
  filterByDate(dates, dateRangeOf(custom(from, to)), (d) => d).shown;

describe('dateRangeOf', () => {
  it('counts presets back from today', () => {
    const today = new Date(2026, 4, 31, 23, 30);
    const range = (preset: DateFilter['preset']) => dateRangeOf({ ...ANY_TIME, preset }, today);
    expect(range('any')).toBeUndefined();
    // February has no 31st.
    expect(range('3m')).toEqual({ from: '2026-02-28', to: '2026-05-31' });
    expect(range('1y')).toEqual({ from: '2025-05-31', to: '2026-05-31' });
    expect(range('5y')).toEqual({ from: '2021-05-31', to: '2026-05-31' });
  });

  it('leaves either end open', () => {
    expect(dateRangeOf(custom('', ''))).toBeUndefined();
    expect(dateRangeOf(custom('2026-01-01', ''))).toEqual({ from: '2026-01-01' });
    expect(dateRangeOf(custom('', '2026-01-01'))).toEqual({ to: '2026-01-01' });
  });

  it('explains dates the wrong way round, and does not use them', () => {
    const wrong = custom('2026-02-01', '2026-01-01');
    expect(dateFilterProblem(wrong)).toMatch(/“From” is after “To”/);
    expect(dateRangeOf(wrong)).toBeUndefined();
    expect(dateFilterProblem(custom('2026-01-01', '2026-01-01'))).toBeUndefined();
  });
});

describe('filterByDate', () => {
  it('includes both end days', () => {
    expect(
      shown(['2025-12-31', '2026-01-01', '2026-01-31', '2026-02-01'], '2026-01-01', '2026-01-31'),
    ).toEqual(['2026-01-01', '2026-01-31']);
  });

  it('puts a date-time on the day it falls on here', () => {
    const lateEvening = new Date(2026, 0, 31, 23, 59).toISOString();
    const justAfter = new Date(2026, 1, 1, 0, 1).toISOString();
    expect(shown([lateEvening, justAfter], '', '2026-01-31')).toEqual([lateEvening]);
    expect(shown([lateEvening, justAfter], '2026-02-01', '')).toEqual([justAfter]);
  });

  it('keeps a year or month that overlaps the range', () => {
    const dates = ['2024', '2025', '2025-05', '2025-06', '2025-07'];
    expect(shown(dates, '2025-06-10', '2025-06-20')).toEqual(['2025', '2025-06']);
  });

  it('counts what it hides for having no date', () => {
    const items = [undefined, '2026-01-01', '2020-01-01', 'sometime'];
    expect(filterByDate(items, { from: '2025-01-01' }, (d) => d)).toEqual({
      shown: ['2026-01-01'],
      undated: 2,
    });
    expect(filterByDate(items, undefined, (d) => d)).toEqual({ shown: items, undated: 0 });
  });
});
