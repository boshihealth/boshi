import { describe, expect, it } from 'vitest';
import { niceStep, yScale } from './TrendChart.tsx';

describe('chart scale', () => {
  it('picks round gridline steps', () => {
    expect(niceStep(10)).toBe(5);
    expect(niceStep(3)).toBe(1);
    expect(niceStep(0.5)).toBe(0.2);
  });

  it('pads the range around the values', () => {
    const { min, max, ticks } = yScale([136.4, 137, 138.2]);
    expect(min).toBeLessThan(136.4);
    expect(max).toBeGreaterThan(138.2);
    expect(ticks[0]).toBe(min);
    expect(ticks.at(-1)).toBe(max);
  });

  it('follows small values when asked, and stays at or above zero', () => {
    const { min, max } = yScale([0.02, 0.05], 0.01);
    expect(min).toBeGreaterThanOrEqual(0);
    expect(min).toBeLessThan(0.02);
    expect(max).toBeLessThan(0.1);
    expect(yScale([0.5]).min).toBe(0);
    expect(yScale([-1, 2]).min).toBeLessThan(-1);
  });
});
