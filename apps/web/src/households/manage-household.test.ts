import { MockClient } from '@medplum/mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callAccounts } from '../people/accounts-api.ts';
import { forgetPortals } from '../portals/connector-api.ts';
import { rememberHouseholds, switchHousehold } from './households.ts';
import { deleteHousehold } from './manage-household.ts';

vi.mock('../people/accounts-api.ts', () => ({ callAccounts: vi.fn() }));
vi.mock('../portals/connector-api.ts', () => ({ forgetPortals: vi.fn() }));
vi.mock('./households.ts', async (original) => ({
  ...(await original<object>()),
  switchHousehold: vi.fn(),
}));

function world() {
  const medplum = new MockClient();
  const signOut = vi.spyOn(medplum, 'signOut').mockResolvedValue();
  const openId = medplum.getProject()?.id ?? '';
  rememberHouseholds([
    { projectId: openId, name: 'Doe Family' },
    { projectId: 'lee', name: 'Lee Family' },
  ]);
  return { medplum, signOut, openId };
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.mocked(callAccounts).mockResolvedValue({ done: true });
});

describe('deleteHousehold', () => {
  it('disconnects the portals first, then opens another household', async () => {
    const { medplum, signOut } = world();
    vi.mocked(switchHousehold).mockResolvedValue(true);
    expect(await deleteHousehold(medplum, 'Doe Family')).toBe(true);
    expect(vi.mocked(forgetPortals).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(callAccounts).mock.invocationCallOrder[0] ?? 0,
    );
    expect(vi.mocked(switchHousehold).mock.calls.map(([, h]) => h.projectId)).toEqual(['lee']);
    expect(signOut).not.toHaveBeenCalled();
    expect(localStorage.getItem('boshi.households')).not.toContain('Doe Family');
  });

  it('signs out when no other household can be opened, even if the server refuses', async () => {
    const { medplum, signOut } = world();
    vi.mocked(switchHousehold).mockResolvedValue(false);
    signOut.mockRejectedValue(new Error('Unauthorized'));
    const clear = vi.spyOn(medplum, 'clear');
    await deleteHousehold(medplum, 'Doe Family');
    expect(clear).toHaveBeenCalled();
  });

  it('deletes nothing while the portals can’t be disconnected', async () => {
    const { medplum, signOut } = world();
    vi.mocked(forgetPortals).mockRejectedValue(new Error('isn’t answering'));
    await expect(deleteHousehold(medplum, 'Doe Family')).rejects.toThrow('isn’t answering');
    expect(callAccounts).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });
});
