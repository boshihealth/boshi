import { describe, expect, it } from 'vitest';
import { lastDue } from './nightly.ts';

const at = (iso: string) => Date.parse(iso);

describe('when a connection is due', () => {
  it('is once a night, between 08:00 and 10:00 UTC, at its own time', () => {
    const times = Array.from({ length: 200 }, (_, i) =>
      lastDue(`connection-${String(i)}`, at('2026-01-02T12:00:00Z')),
    );
    expect(Math.min(...times)).toBeGreaterThanOrEqual(at('2026-01-02T08:00:00Z'));
    expect(Math.max(...times)).toBeLessThan(at('2026-01-02T10:00:00Z'));
    expect(new Set(times).size).toBeGreaterThan(190);
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan(90 * 60_000);
  });

  it('stays the same until the next night, whenever it is asked', () => {
    const due = lastDue('a', at('2026-01-02T10:00:00Z'));
    expect(lastDue('a', due)).toBe(due);
    expect(lastDue('a', at('2026-01-03T07:59:00Z'))).toBe(due);
    expect(lastDue('a', due - 1)).toBeLessThan(at('2026-01-01T10:00:00Z'));
    expect(lastDue('a', at('2026-01-03T10:00:00Z'))).toBeGreaterThan(at('2026-01-03T08:00:00Z'));
  });
});
