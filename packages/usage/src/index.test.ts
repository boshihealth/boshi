import { describe, expect, it } from 'vitest';
import {
  addCounts,
  errorPlace,
  MAX_COUNT,
  MAX_ERRORS,
  parseCounts,
  parseSummary,
  type DailySummary,
} from './index.ts';

const summary: DailySummary = {
  format: 1,
  household: '3f0e8a52-6c1b-4d9e-8a77-0b1c2d3e4f50',
  day: '2026-12-26',
  boshiVersion: '0.1.0',
  medplumVersion: '5.3.1',
  features: { 'page.home': 3, 'add.log': 1 },
  errors: [{ type: 'TypeError', place: 'index-DCJZr7Dw.js:12:3456', count: 2 }],
};
const withError = (error: object) => ({ ...summary, errors: [error] });

describe('parseSummary', () => {
  it('takes a summary with only what is on the list', () => {
    expect(parseSummary(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
  });

  it.each([
    ['a field that is not on the list', { ...summary, name: 'Jane' }],
    ['a feature that is not on the list', { ...summary, features: { 'add.cetirizine': 1 } }],
    ['text for a count', { ...summary, features: { 'page.home': 'Jane' } }],
    ['a count of nothing', { ...summary, features: { 'page.home': 0 } }],
    ['a huge count', { ...summary, features: { 'page.home': MAX_COUNT + 1 } }],
    ['an ID that is not random', { ...summary, household: 'doe-family' }],
    ['a day that does not exist', { ...summary, day: '2026-02-31' }],
    ['text for a version', { ...summary, boshiVersion: 'Jane’s server' }],
    ['an error message', withError({ ...summary.errors[0], message: 'Jane' })],
    ['an address', withError({ type: 'Error', place: 'https://a/b.js:1:2', count: 1 })],
    ['a made-up kind of error', withError({ type: 'Jane', place: 'unknown', count: 1 })],
    ['nothing', null],
    ['a list', [summary]],
  ])('refuses %s', (_, value) => {
    expect(parseSummary(value)).toBeUndefined();
  });
});

describe('errorPlace', () => {
  it('keeps the kind and the place in the app, never the message or address', () => {
    const error = new TypeError('Jane Doe is not a function');
    error.stack = `TypeError: Jane Doe is not a function
      at x (https://home.example.test/assets/index-DCJZr7Dw.js:12:3456)
      at https://home.example.test/assets/other-abc.js:1:2`;
    expect(errorPlace(error)).toEqual({ type: 'TypeError', place: 'index-DCJZr7Dw.js:12:3456' });
  });

  it('says little about anything unusual', () => {
    const named = new Error('x');
    named.name = 'Jane';
    named.stack = 'at https://home.example.test/members/123/summary:1:2';
    expect(errorPlace(named)).toEqual({ type: 'Other', place: 'unknown' });
    expect(errorPlace('Jane')).toEqual({ type: 'Other', place: 'unknown' });
    expect(errorPlace(undefined)).toEqual({ type: 'Other', place: 'unknown' });
  });
});

describe('addCounts', () => {
  it('adds up features and the same errors, within the limits', () => {
    const one = { type: 'Error', place: 'a.js:1:1', count: 1 } as const;
    const total = addCounts(
      { features: { 'page.home': MAX_COUNT }, errors: [one] },
      { features: { 'page.home': 5, 'add.log': 2 }, errors: [one] },
    );
    expect(total).toEqual({
      features: { 'page.home': MAX_COUNT, 'add.log': 2 },
      errors: [{ ...one, count: 2 }],
    });
    const many = Array.from({ length: 50 }, (_, i) => ({ ...one, place: `a.js:1:${String(i)}` }));
    const capped = addCounts(total, { features: {}, errors: many });
    expect(capped.errors).toHaveLength(MAX_ERRORS);
    expect(parseCounts(capped)).toEqual(capped);
  });
});
