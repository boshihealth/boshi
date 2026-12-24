import { MockClient } from '@medplum/mock';
import { describe, expect, it, vi } from 'vitest';
import { formatServerVersion, getMedplumVersion } from './serverInfo.ts';

describe('formatServerVersion', () => {
  it('drops the build id', () => {
    expect(formatServerVersion('5.3.1-87a80a0')).toBe('5.3.1');
    expect(formatServerVersion('5.3.1')).toBe('5.3.1');
    expect(formatServerVersion(undefined)).toBeUndefined();
    expect(formatServerVersion('')).toBeUndefined();
  });
});

describe('getMedplumVersion', () => {
  it("reads the version from the server's capability statement", async () => {
    const medplum = new MockClient();
    const get = vi.spyOn(medplum, 'get').mockResolvedValue({
      resourceType: 'CapabilityStatement',
      software: { name: 'medplum', version: '5.3.1-87a80a0' },
    });
    await expect(getMedplumVersion(medplum)).resolves.toBe('5.3.1');
    expect(String(get.mock.calls[0]?.[0])).toMatch(/fhir\/R4\/metadata$/);
  });
});
