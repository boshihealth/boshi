import { isUsageDataOn, personIdOf } from '@boshi/fhir-model';
import type { Patient, Practitioner, Project, ProjectMembership } from '@medplum/fhirtypes';
import { describe, expect, it, vi } from 'vitest';
import { AccountsError, type Context } from './accounts.ts';
import { FakeMedplum } from './fake-medplum.ts';
import { authorizeSelf } from './linked.ts';
import { createHousehold, parseNewHousehold } from './new-household.ts';

/** Dan, with a login in the Doe household. */
function world() {
  const medplum = new FakeMedplum();
  medplum.put({ resourceType: 'Project', id: 'doe', name: 'Doe' });
  const dan = medplum.addPerson({
    household: 'doe',
    userId: 'dan',
    email: 'dan@example.com',
    joined: true,
  });
  medplum.signIn('dan-token', dan);
  const danInDoe = medplum.resources.get(dan.profile.reference ?? '') as Patient;
  medplum.put(
    {
      ...danInDoe,
      name: [{ given: ['Dan'], family: 'Doe' }],
      birthDate: '1985-03-14',
      telecom: [{ system: 'phone', value: '555-0100' }],
    },
    'doe',
  );
  const ctx: Context = { api: medplum, webOrigin: 'https://boshi.example' };
  const create = async (name = 'Lee Family') =>
    createHousehold(ctx, await authorizeSelf(medplum, 'dan-token'), { name, usageData: false });
  return { medplum, ctx, dan, create };
}

describe('createHousehold', () => {
  it('makes the person its owner, admin and first member, as themselves', async () => {
    const { medplum, create } = world();
    const { householdId, name } = await create();
    expect(name).toBe('Lee Family');

    const project = medplum.resources.get(`Project/${householdId}`) as Project;
    expect(project.owner?.reference).toBe('User/dan');
    expect(isUsageDataOn(project)).toBe(false);

    const membership = medplum
      .all<ProjectMembership>('ProjectMembership')
      .find((m) => m.project.reference === `Project/${householdId}`);
    expect(membership?.admin).toBe(true);
    const there = medplum.resources.get(membership?.profile.reference ?? '') as Patient;
    expect(there.resourceType).toBe('Patient');
    expect(there.meta?.project).toBe(householdId);
    expect(there.name).toEqual([{ given: ['Dan'], family: 'Doe' }]);
    expect(there.birthDate).toBe('1985-03-14');
    // Only who they are is copied.
    expect(there.telecom).toBeUndefined();
    expect(medplum.all<Practitioner>('Practitioner')).toEqual([]);

    const ids = medplum.all<Patient>('Patient').map((p) => personIdOf(p));
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeDefined();
    expect(ids[0]).toBe(ids[1]);
  });

  it('finishes a household an earlier try left half made, instead of making another', async () => {
    const { medplum, create } = world();
    vi.spyOn(medplum, 'create').mockRejectedValueOnce(new Error('Medplum stopped'));
    await expect(create()).rejects.toThrow('Medplum stopped');
    await create();
    const named = medplum.all<Project>('Project').filter((p) => p.name === 'Lee Family');
    expect(named).toHaveLength(1);
    // A second one of the same name is fine once the first is finished.
    await create();
    expect(medplum.all<Project>('Project').filter((p) => p.name === 'Lee Family')).toHaveLength(2);
  });

  it('needs to know who the person is', async () => {
    const { medplum, dan, create } = world();
    medplum.put({ ...dan, profile: { reference: 'Practitioner/x' } }, 'doe');
    await expect(create()).rejects.toBeInstanceOf(AccountsError);
    expect(medplum.all<Project>('Project')).toHaveLength(1);
  });
});

describe('parseNewHousehold', () => {
  it('takes a name and a usage-data choice', () => {
    expect(parseNewHousehold({ name: '  Lee Family ', usageData: true })).toEqual({
      name: 'Lee Family',
      usageData: true,
    });
    for (const bad of [undefined, { name: 'Lee', usageData: true }, { name: 'Lee Family' }]) {
      expect(() => parseNewHousehold(bad)).toThrow(AccountsError);
    }
  });
});
