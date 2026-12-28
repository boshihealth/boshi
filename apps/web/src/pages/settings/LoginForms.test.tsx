import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { badRequest, OperationOutcomeError } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signIn } from '../../auth.ts';
import { knownHouseholds, rememberHouseholds } from '../../households/households.ts';
import { AccountsApiError, callAccounts } from '../../people/accounts-api.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { MyLoginButtons } from './LoginForms.tsx';

vi.mock('../../auth.ts', () => ({ signIn: vi.fn() }));
vi.mock('../../people/accounts-api.ts', async (original) => ({
  ...(await original<object>()),
  callAccounts: vi.fn(),
}));

async function open(button: 'Change email' | 'Change password') {
  const medplum = new MockClient();
  const onChanged = vi.fn();
  vi.spyOn(medplum, 'get').mockResolvedValue({ user: { email: 'dan@example.com' } });
  const post = vi.spyOn(medplum, 'post').mockResolvedValue({});
  renderWithProviders(
    <MantineProvider>
      <Notifications />
      <MyLoginButtons email="dan@example.com" onChanged={onChanged} />
    </MantineProvider>,
    { medplum },
  );
  await userEvent.click(await screen.findByRole('button', { name: button }));
  const dialog = within(await screen.findByRole('dialog', { name: button }));
  const fill = async (fields: Record<string, string>) => {
    for (const [label, value] of Object.entries(fields)) {
      await userEvent.type(dialog.getByLabelText(new RegExp(`^${label}`)), value);
    }
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
  };
  return { medplum, post, dialog, fill, onChanged };
}

const closed = () =>
  waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe('MyLoginButtons', () => {
  it('changes the password, and signs back in with the new one', async () => {
    rememberHouseholds([{ projectId: 'lee', name: 'Lee Family' }]);
    const { medplum, post, fill } = await open('Change password');
    await fill({
      'Current password': 'old secret',
      'New password': 'new secret',
      'Type it again': 'new secret',
    });
    await closed();
    expect(post).toHaveBeenCalledWith('auth/changepassword', {
      oldPassword: 'old secret',
      newPassword: 'new secret',
    });
    expect(vi.mocked(signIn).mock.calls[0]?.[1]).toEqual({
      email: 'dan@example.com',
      password: 'new secret',
    });
    // Still knows the way to the other household.
    expect(knownHouseholds(medplum).map((h) => h.projectId)).toContain('lee');
  });

  it('says so when the current password is wrong, and changes nothing', async () => {
    const { post, dialog, fill } = await open('Change password');
    post.mockRejectedValue(new OperationOutcomeError(badRequest('Incorrect password')));
    await fill({
      'Current password': 'nope',
      'New password': 'new secret',
      'Type it again': 'new secret',
    });
    expect(await dialog.findByText(/current password isn’t right/)).toBeDefined();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('checks the new password before sending it', async () => {
    const { post, dialog, fill } = await open('Change password');
    await fill({
      'Current password': 'old secret',
      'New password': 'new secret',
      'Type it again': 'new sceret',
    });
    expect(dialog.getByText(/don't match/)).toBeDefined();
    expect(post).not.toHaveBeenCalled();
  });

  it('changes the email, and signs back in with it', async () => {
    vi.mocked(callAccounts).mockResolvedValue({ email: 'dan@new.example' });
    const { fill, onChanged } = await open('Change email');
    await fill({ 'New email': 'Dan@New.example', 'Your password': 'secret' });
    await closed();
    expect(vi.mocked(callAccounts).mock.calls[0]?.slice(1)).toEqual([
      'POST',
      '/me/email',
      { email: 'dan@new.example', password: 'secret' },
    ]);
    expect(vi.mocked(signIn).mock.calls[0]?.[1]).toEqual({
      email: 'dan@new.example',
      password: 'secret',
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows why an email was refused', async () => {
    vi.mocked(callAccounts).mockRejectedValue(
      new AccountsApiError(
        409,
        'conflict',
        'Someone else on this server signs in with that email.',
      ),
    );
    const { dialog, fill } = await open('Change email');
    await fill({ 'New email': 'ann@example.com', 'Your password': 'secret' });
    expect(await dialog.findByText(/Someone else on this server/)).toBeDefined();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('goes to the sign-in page if it was saved but signing back in failed', async () => {
    vi.mocked(callAccounts).mockResolvedValue({ email: 'dan@new.example' });
    vi.mocked(signIn).mockRejectedValue(new Error('Load failed'));
    const { medplum, fill } = await open('Change email');
    const signedOut = vi.spyOn(medplum, 'clearActiveLogin');
    await fill({ 'New email': 'dan@new.example', 'Your password': 'secret' });
    expect(await screen.findByText(/dan@new.example\. Please sign in again\./)).toBeDefined();
    expect(signedOut).toHaveBeenCalled();
  });
});
