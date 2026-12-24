import { USAGE_DATA_EXTENSION_URL } from '@boshi/fhir-model';
import { MockClient } from '@medplum/mock';
import { describe, expect, it } from 'vitest';
import { householdAllowsUsageData, saveUsageData, withUsageData } from './usageData.ts';

const other = { url: 'https://example.org/other', valueString: 'kept' };

describe('withUsageData', () => {
  it('adds the choice and keeps other extensions', () => {
    expect(withUsageData([other], false)).toEqual([
      other,
      { url: USAGE_DATA_EXTENSION_URL, valueBoolean: false },
    ]);
  });

  it('replaces an earlier choice', () => {
    const once = withUsageData(undefined, true);
    expect(withUsageData(once, false)).toEqual([
      { url: USAGE_DATA_EXTENSION_URL, valueBoolean: false },
    ]);
  });
});

describe('householdAllowsUsageData', () => {
  it('is on unless the household turned it off', () => {
    expect(householdAllowsUsageData({ resourceType: 'Project' })).toBe(true);
    expect(
      householdAllowsUsageData({ resourceType: 'Project', extension: withUsageData([], false) }),
    ).toBe(false);
  });
});

describe('saveUsageData', () => {
  it("stores the choice on the household's Project", async () => {
    const medplum = new MockClient();
    await saveUsageData(medplum, false);
    const project = await medplum.readResource('Project', '123', { cache: 'no-cache' });
    expect(householdAllowsUsageData(project)).toBe(false);
    await saveUsageData(medplum, true);
    const again = await medplum.readResource('Project', '123', { cache: 'no-cache' });
    expect(again.extension?.filter((e) => e.url === USAGE_DATA_EXTENSION_URL)).toHaveLength(1);
    expect(householdAllowsUsageData(again)).toBe(true);
  });
});
