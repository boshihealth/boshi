import { isUsageDataOn } from '@boshi/fhir-model';
import type { Patient, Project, ProjectMembership, User } from '@medplum/fhirtypes';
import { describe, expect, it, vi } from 'vitest';
import { AccountsError, type Context } from './accounts.ts';
import { FakeMedplum } from './fake-medplum.ts';
import { createHouseholdFor, parseHouseholdForOther } from './household-for-other.ts';
import { authorizeSelf } from './linked.ts';

const lee = { name: 'Lee Family', firstName: 'Mei', lastName: 'Lee', email: 'mei@example.com' };

/** Olive runs the server; Ann is only an admin of the same household. */
function world() {
  const medplum = new FakeMedplum();
  medplum.put({ resourceType: 'Project', id: 'admin', name: 'Super Admin', superAdmin: true });
  medplum.put({ resourceType: 'Project', id: 'doe', name: 'Doe Family' });
  const olive = { userId: 'olive', email: 'olive@example.com', admin: true, joined: true };
  medplum.addPerson({ household: 'admin', ...olive });
  medplum.signIn('olive', medplum.addPerson({ household: 'doe', ...olive }));
  const ann = { userId: 'ann', email: 'ann@example.com', admin: true, joined: true };
  medplum.signIn('ann', medplum.addPerson({ household: 'doe', ...ann }));
  const ctx: Context = { api: medplum, webOrigin: 'https://boshi.example' };
  return {
    medplum,
    create: async (input = lee, token = 'olive') =>
      createHouseholdFor(ctx, await authorizeSelf(medplum, token), input),
    named: () => medplum.all<Project>('Project').filter((p) => p.name === 'Lee Family'),
  };
}

describe('createHouseholdFor', () => {
  it('makes them its owner, admin and only member, with a link to send', async () => {
    const w = world();
    const result = await w.create();
    expect(result.kind === 'link' && result.link.url).toContain('mei%40example.com');

    const project = w.named()[0];
    const id = project?.id ?? '';
    const user = w.medplum.all<User>('User').find((u) => u.email === lee.email);
    expect(project?.owner?.reference).toBe(`User/${user?.id ?? ''}`);
    expect(project && isUsageDataOn(project)).toBe(false);
    const inside = w.medplum
      .all<ProjectMembership>('ProjectMembership')
      .filter((m) => m.project.reference === `Project/${id}`);
    // Olive isn't in it.
    expect(inside.map((m) => [m.user.reference, m.admin])).toEqual([
      [project?.owner?.reference, true],
    ]);
    const patient = w.medplum.resources.get(inside[0]?.profile.reference ?? '') as Patient;
    expect(patient.name).toEqual([{ given: ['Mei'], family: 'Lee' }]);
    expect(patient.meta?.project).toBe(id);
  });

  it('gives a new link for the same household until they join', async () => {
    const w = world();
    const first = await w.create();
    const second = await w.create();
    expect(w.named()).toHaveLength(1);
    expect(second.membershipId).toBe(first.membershipId);
    expect(second.kind === 'link' && first.kind === 'link' && second.link.url).not.toBe(
      first.kind === 'link' && first.link.url,
    );
    for (const user of w.medplum.all<User>('User').filter((u) => u.email === lee.email)) {
      w.medplum.put({ ...user, emailVerified: true });
    }
    expect((await w.create()).kind).toBe('existing');
    expect(w.named()).toHaveLength(2);
  });

  it('leaves nothing behind when it can’t be finished', async () => {
    const w = world();
    vi.spyOn(w.medplum, 'invite').mockRejectedValueOnce(new Error('Medplum stopped'));
    await expect(w.create()).rejects.toThrow('Medplum stopped');
    expect(w.named()).toEqual([]);
    expect(w.medplum.all<Patient>('Patient')).toHaveLength(3);
  });

  it('is only for whoever runs the server, and not for themselves', async () => {
    const w = world();
    await expect(w.create(lee, 'ann')).rejects.toThrow(/set up this server/);
    await expect(w.create({ ...lee, email: 'olive@example.com' })).rejects.toThrow(/your own/);
    expect(w.named()).toEqual([]);
  });

  it('needs every detail', () => {
    expect(parseHouseholdForOther({ ...lee, name: ' Lee Family ' })).toEqual(lee);
    for (const field of Object.keys(lee)) {
      expect(() => parseHouseholdForOther({ ...lee, [field]: ' ' })).toThrow(AccountsError);
    }
    expect(() => parseHouseholdForOther(undefined)).toThrow(AccountsError);
  });
});
