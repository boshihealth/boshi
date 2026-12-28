import type { Login, Patient, Project, User } from '@medplum/fhirtypes';
import { describe, expect, it, vi } from 'vitest';
import { AccountsError, authorizeCaller } from './accounts.ts';
import { deleteHousehold, parseHouseholdName, type DeleteContext } from './delete-household.ts';
import { FakeMedplum } from './fake-medplum.ts';
import type { Usage } from './usage.ts';

/** Olive runs the server; Ann is only in Doe; Dan is in Doe and Lee. */
function world() {
  const medplum = new FakeMedplum();
  medplum.put({ resourceType: 'Project', id: 'admin', name: 'Super Admin', superAdmin: true });
  medplum.put<Project>({ resourceType: 'Project', id: 'doe', name: 'Doe Family' }, 'doe');
  medplum.put<Project>({ resourceType: 'Project', id: 'lee', name: 'Lee Family' }, 'lee');
  const olive = { userId: 'olive', email: 'olive@example.com', admin: true };
  medplum.addPerson({ household: 'admin', ...olive });
  medplum.signIn('olive', medplum.addPerson({ household: 'doe', ...olive }));
  const ann = medplum.addPerson({
    household: 'doe',
    userId: 'ann',
    email: 'ann@example.com',
    admin: true,
  });
  medplum.signIn('ann', ann);
  medplum.addLogin('ann', true);
  for (const household of ['doe', 'lee']) {
    medplum.addPerson({ household, userId: 'dan', email: 'dan@example.com' });
  }
  medplum.addLogin('dan', true);
  const clear = vi.fn(() => Promise.resolve());
  const ctx: DeleteContext = {
    api: medplum,
    webOrigin: 'https://boshi.example',
    usage: { clear } as unknown as Usage,
  };
  return {
    medplum,
    clear,
    remove: async (name: string, token = 'ann', wait?: number) =>
      deleteHousehold(ctx, await authorizeCaller(medplum, token), name, wait),
  };
}

describe('deleteHousehold', () => {
  it('deletes everything in it, and the logins used nowhere else', async () => {
    const w = world();
    expect(await w.remove('doe family')).toEqual({ done: true });
    const left = [...w.medplum.resources.values()];
    expect(left.filter((r) => r.meta?.project === 'doe')).toEqual([]);
    expect(w.medplum.all<Patient>('Patient')).toHaveLength(2);
    // Dan is in Lee too, and Olive runs the server.
    expect(w.medplum.all<User>('User').map((u) => u.id)).toEqual(['olive', 'dan']);
    expect(w.medplum.all<Login>('Login').map((l) => l.user.reference)).toEqual(['User/dan']);
    expect(w.clear).toHaveBeenCalledWith('doe');
  });

  it('needs its name, from an admin', async () => {
    const w = world();
    await expect(w.remove('Lee Family')).rejects.toThrow('That isn’t this household’s name.');
    await expect(w.remove('Doe Family', 'nobody')).rejects.toBeInstanceOf(AccountsError);
    expect(w.medplum.resources.has('Project/doe')).toBe(true);
    expect(parseHouseholdName({ name: ' Doe Family ' })).toBe('Doe Family');
    expect(() => parseHouseholdName({ name: ' ' })).toThrow(AccountsError);
  });

  it('tries again by itself, as nobody can sign in to do it', async () => {
    const w = world();
    const spy = vi.spyOn(w.medplum, 'expunge').mockRejectedValueOnce(new Error('stopped'));
    expect(await w.remove('Doe Family')).toEqual({ done: true });
    expect(spy.mock.calls.filter(([type]) => type === 'Project')).toHaveLength(2);
    expect(w.medplum.resources.has('Project/doe')).toBe(false);
  });

  it('keeps every login if the records could not be deleted', async () => {
    const w = world();
    vi.spyOn(w.medplum, 'expunge').mockRejectedValue(new Error('stopped'));
    await expect(w.remove('Doe Family')).rejects.toThrow('stopped');
    expect(w.medplum.all<User>('User')).toHaveLength(3);
  });

  it('answers while a big one is still going', async () => {
    const w = world();
    let finish: () => void = () => undefined;
    vi.spyOn(w.medplum, 'expunge').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    expect(await w.remove('Doe Family', 'ann', 5)).toEqual({ done: false });
    finish();
    await vi.waitFor(() => {
      expect(w.clear).toHaveBeenCalledWith('doe');
    });
  });
});
