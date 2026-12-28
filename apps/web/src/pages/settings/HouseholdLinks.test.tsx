import { MockClient } from '@medplum/mock';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signIn } from '../../auth.ts';
import { knownHouseholds, rememberHouseholds } from '../../households/households.ts';
import { createHousehold, loadMyHouseholds, type MyHousehold } from '../../households/linked.ts';
import { MembersProvider } from '../../members/MembersContext.tsx';
import { renderWithProviders } from '../../test-utils.tsx';
import { HouseholdLinks } from './HouseholdLinks.tsx';

vi.mock('../../households/linked.ts', async (original) => ({
  ...(await original<object>()),
  createHousehold: vi.fn(),
  loadMyHouseholds: vi.fn(),
}));
vi.mock('../../auth.ts', () => ({ signIn: vi.fn() }));

const doe: MyHousehold = {
  householdId: 'doe',
  name: 'Doe Family',
  patientId: 'dan',
  admin: true,
  current: true,
};

async function openForm() {
  const medplum = new MockClient();
  vi.spyOn(medplum, 'get').mockResolvedValue({ user: { email: 'dan@example.com' } });
  renderWithProviders(<HouseholdLinks />, { medplum });
  await userEvent.click(await screen.findByRole('button', { name: 'Add new household' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Add new household' }));
  return { medplum, dialog };
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.mocked(loadMyHouseholds).mockResolvedValue([doe]);
  vi.mocked(createHousehold).mockResolvedValue({ householdId: 'lee', name: 'Lee Family' });
});

describe('HouseholdLinks', () => {
  it('creates a household, opens it, and still knows the way back', async () => {
    rememberHouseholds([{ projectId: 'doe', name: 'Doe Family' }]);
    // Like signing in to one household: the device then knows only that one.
    vi.mocked(signIn).mockImplementation(() => {
      rememberHouseholds([{ projectId: 'lee', name: 'Lee Family' }]);
      return Promise.resolve();
    });
    const { medplum, dialog } = await openForm();
    await userEvent.type(dialog.getByLabelText(/Household name/), 'Lee Family');
    await userEvent.type(dialog.getByLabelText(/Your password/), 'secret');
    await userEvent.click(dialog.getByRole('button', { name: 'Create and open' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(vi.mocked(createHousehold).mock.calls[0]?.[1]).toEqual({
      name: 'Lee Family',
      usageData: true,
    });
    expect(vi.mocked(signIn).mock.calls[0]?.slice(1)).toEqual([
      { email: 'dan@example.com', password: 'secret' },
      'lee',
    ]);
    expect(knownHouseholds(medplum).map((h) => h.projectId)).toContain('doe');
  });

  it('does not make a second household after a mistyped password', async () => {
    vi.mocked(signIn).mockRejectedValueOnce(new Error('Email or password is invalid'));
    const { dialog } = await openForm();
    await userEvent.type(dialog.getByLabelText(/Household name/), 'Lee Family');
    await userEvent.type(dialog.getByLabelText(/Your password/), 'wrong');
    await userEvent.click(dialog.getByRole('button', { name: 'Create and open' }));
    expect(await dialog.findByText(/that password didn’t work/)).toBeDefined();
    await userEvent.click(dialog.getByRole('button', { name: 'Open it' }));
    await waitFor(() => {
      expect(signIn).toHaveBeenCalledTimes(2);
    });
    expect(createHousehold).toHaveBeenCalledTimes(1);
  });

  it('offers switching only when this device knows another household', async () => {
    renderWithProviders(<HouseholdLinks />, { medplum: new MockClient() });
    await screen.findByRole('button', { name: 'Add new household' });
    expect(screen.queryByRole('button', { name: 'Switch household' })).toBeNull();
    cleanup();
    rememberHouseholds([{ projectId: 'lee', name: 'Lee Family' }]);
    renderWithProviders(
      <MembersProvider>
        <HouseholdLinks />
      </MembersProvider>,
      { medplum: new MockClient() },
    );
    await userEvent.click(screen.getByRole('button', { name: 'Switch household' }));
    expect(await screen.findByRole('button', { name: /Lee Family/ })).toBeDefined();
  });

  it('asks for a name and password first', async () => {
    const { dialog } = await openForm();
    await userEvent.click(dialog.getByRole('button', { name: 'Create and open' }));
    expect(dialog.getByText('Enter your password.')).toBeDefined();
    expect(createHousehold).not.toHaveBeenCalled();
  });
});
