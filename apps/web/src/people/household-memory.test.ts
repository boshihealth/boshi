import { afterEach, describe, expect, it } from 'vitest';
import { rememberedHousehold, rememberHousehold } from './household-memory.ts';

describe('household memory', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('prefers the household named in the URL', () => {
    rememberHousehold('stored-id');
    expect(rememberedHousehold('?household=from-link')).toBe('from-link');
  });

  it('falls back to the household remembered on this device', () => {
    rememberHousehold('stored-id');
    expect(rememberedHousehold('')).toBe('stored-id');
  });

  it('ignores values that are not IDs', () => {
    rememberHousehold('not an id!');
    expect(rememberedHousehold('?household=%3Cscript%3E')).toBeUndefined();
  });
});
