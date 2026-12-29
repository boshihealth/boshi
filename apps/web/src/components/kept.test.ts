import { MockClient } from '@medplum/mock';
import { describe, expect, it, vi } from 'vitest';
import { forgetKept, recall, recordsChanged, startKeeping } from './kept.ts';

describe('kept', () => {
  it('gives back what was kept, to the same client only', () => {
    const medplum = new MockClient();
    startKeeping<string>(medplum, 'home')('a');
    expect(recall(medplum, 'home')).toBe('a');
    expect(recall(medplum, 'other')).toBeUndefined();
    expect(recall(new MockClient(), 'home')).toBeUndefined();
  });

  it("never shows one household's pages in another", () => {
    const medplum = new MockClient();
    const project = vi.spyOn(medplum, 'getProject');
    project.mockReturnValue({ resourceType: 'Project', id: 'one' });
    startKeeping<string>(medplum, 'home')('a');
    project.mockReturnValue({ resourceType: 'Project', id: 'two' });
    expect(recall(medplum, 'home')).toBeUndefined();
  });

  it('does not keep what was being read while records were saved', () => {
    const medplum = new MockClient();
    const keep = startKeeping<string>(medplum, 'home');
    recordsChanged();
    keep('from before');
    expect(recall(medplum, 'home')).toBeUndefined();
  });

  it('forgets on signing out, including what is still being read', () => {
    const medplum = new MockClient();
    startKeeping<string>(medplum, 'home')('a');
    const keep = startKeeping<string>(medplum, 'labs');
    forgetKept(medplum);
    keep('late');
    expect(recall(medplum, 'home')).toBeUndefined();
    expect(recall(medplum, 'labs')).toBeUndefined();
  });

  it('lets go of the oldest when there are many', () => {
    const medplum = new MockClient();
    for (let i = 0; i <= 40; i++) {
      startKeeping<number>(medplum, `page ${String(i)}`)(i);
    }
    expect(recall(medplum, 'page 0')).toBeUndefined();
    expect(recall(medplum, 'page 1')).toBe(1);
    expect(recall(medplum, 'page 40')).toBe(40);
  });
});
