import type { LoginState } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { describe, expect, it, vi } from 'vitest';
import { canChangeSettings, renameHousehold } from './household.ts';

describe('renameHousehold', () => {
  it('renames the Project and refreshes the session so the header shows the new name', async () => {
    const medplum = new MockClient();
    const login = { accessToken: 't', profile: { reference: 'Practitioner/123' } } as LoginState;
    vi.spyOn(medplum, 'getActiveLogin').mockReturnValue(login);
    const refresh = vi.spyOn(medplum, 'setActiveLogin').mockResolvedValue(undefined);

    const project = await renameHousehold(medplum, '  Doe Family  ');

    expect(project.name).toBe('Doe Family');
    expect((await medplum.readResource('Project', '123', { cache: 'no-cache' })).name).toBe(
      'Doe Family',
    );
    expect(refresh).toHaveBeenCalledWith(login);
  });

  it('refuses names Medplum would reject', async () => {
    const medplum = new MockClient();
    const patch = vi.spyOn(medplum, 'patchResource');
    await expect(renameHousehold(medplum, 'Doe')).rejects.toThrow(/at least 4/);
    expect(patch).not.toHaveBeenCalled();
  });
});

describe('canChangeSettings', () => {
  it('lets household admins and the server admin change settings', () => {
    const medplum = new MockClient();
    expect(canChangeSettings(medplum)).toBe(false);
    vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(true);
    expect(canChangeSettings(medplum)).toBe(true);
  });
});
