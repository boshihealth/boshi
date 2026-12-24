import { HOUSEHOLD_EXTENSION, isUsageDataOn } from '@boshi/fhir-model';
import type { Project } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { describe, expect, it, vi } from 'vitest';
import { DefaultLoginError } from './settings/defaultLogin.ts';
import { runSetup } from './setup.ts';

const credentials = { email: 'parent@example.org', password: 'a long password' };
const request = { householdName: 'Doe Family', members: [], usageData: false };

/** MockClient lacks Project/$init and password sign-in, so stand them in. */
function setupClient() {
  const medplum = new MockClient();
  const created: Project = { resourceType: 'Project', id: 'p-home', name: 'Doe Family' };
  vi.spyOn(medplum, 'get').mockResolvedValue({ user: { resourceType: 'User', id: 'u1' } });
  const post = vi.spyOn(medplum, 'post').mockResolvedValue(created);
  const update = vi
    .spyOn(medplum, 'updateResource')
    .mockImplementation((resource) => Promise.resolve(resource as never));
  vi.spyOn(medplum, 'startLogin').mockResolvedValue({ login: 'l1', code: 'c1' });
  vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
  return { medplum, post, update };
}

describe('runSetup', () => {
  it("refuses to create anything while Medplum's default login works", async () => {
    const { medplum, post } = setupClient();
    const run = runSetup(medplum, credentials, request, undefined, () => Promise.resolve('unsafe'));
    await expect(run).rejects.toBeInstanceOf(DefaultLoginError);
    await expect(run).rejects.toMatchObject({ status: 'unsafe' });
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses when the login check could not be done', async () => {
    const { medplum, post } = setupClient();
    await expect(
      runSetup(medplum, credentials, request, undefined, () => Promise.resolve('unknown')),
    ).rejects.toMatchObject({ status: 'unknown' });
    expect(post).not.toHaveBeenCalled();
  });

  it('marks the household and stores its usage-data choice', async () => {
    const { medplum, update } = setupClient();
    await runSetup(medplum, credentials, request, undefined, () => Promise.resolve('safe'));
    const saved = update.mock.calls[0]?.[0] as Project;
    expect(saved.extension).toContainEqual(HOUSEHOLD_EXTENSION);
    expect(isUsageDataOn(saved)).toBe(false);
  });
});
