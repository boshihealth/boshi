import { describe, expect, it } from 'vitest';
import { USAGE_DATA_EXTENSION_URL, isUsageDataOn, usageDataExtension } from './index.ts';

describe('isUsageDataOn', () => {
  it('is on by default when nothing is recorded', () => {
    expect(isUsageDataOn(undefined)).toBe(true);
    expect(isUsageDataOn({})).toBe(true);
    expect(
      isUsageDataOn({ extension: [{ url: 'https://example.org/other', valueBoolean: false }] }),
    ).toBe(true);
  });

  it('reads a recorded choice', () => {
    expect(isUsageDataOn({ extension: [usageDataExtension(false)] })).toBe(false);
    expect(isUsageDataOn({ extension: [usageDataExtension(true)] })).toBe(true);
  });
});

describe('usageDataExtension', () => {
  it('uses the Boshi usage-data URL', () => {
    expect(usageDataExtension(false)).toEqual({
      url: USAGE_DATA_EXTENSION_URL,
      valueBoolean: false,
    });
    expect(USAGE_DATA_EXTENSION_URL).toBe(
      'https://boshihealth.com/fhir/StructureDefinition/usage-data',
    );
  });
});
