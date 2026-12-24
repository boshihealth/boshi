import { badRequest, OperationOutcomeError } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test-utils.tsx';
import { SetPasswordPage } from './SetPasswordPage.tsx';

const url = '/setpassword/req-1/secret-1?household=p-doe&email=jane%40example.com';
const path = '/setpassword/:id/:secret';

describe('SetPasswordPage', () => {
  it('checks that the two passwords match before sending anything', async () => {
    const medplum = new MockClient();
    const post = vi.spyOn(medplum, 'post');
    const user = userEvent.setup();
    renderWithProviders(<SetPasswordPage />, { medplum, url, path });

    expect(screen.getByLabelText<HTMLInputElement>(/Your email/).value).toBe('jane@example.com');
    await user.type(screen.getByLabelText(/New password/), 'blue-kite-42');
    await user.type(screen.getByLabelText(/Type it again/), 'blue-kite-43');
    await user.click(screen.getByRole('button', { name: 'Save and sign in' }));

    expect(screen.getByText("The two passwords don't match.")).toBeDefined();
    expect(post).not.toHaveBeenCalled();
  });

  it('sets the password, then signs in to the household from the link', async () => {
    const medplum = new MockClient();
    const post = vi.spyOn(medplum, 'post').mockResolvedValue({});
    const startLogin = vi
      .spyOn(medplum, 'startLogin')
      .mockResolvedValue({ login: 'l1', code: 'c1' });
    vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
    const user = userEvent.setup();
    renderWithProviders(<SetPasswordPage />, { medplum, url, path });

    await user.type(screen.getByLabelText(/New password/), 'blue-kite-42');
    await user.type(screen.getByLabelText(/Type it again/), 'blue-kite-42');
    await user.click(screen.getByRole('button', { name: 'Save and sign in' }));

    await waitFor(() => {
      expect(startLogin).toHaveBeenCalledWith({
        email: 'jane@example.com',
        password: 'blue-kite-42',
        projectId: 'p-doe',
      });
    });
    expect(post).toHaveBeenCalledWith('auth/setpassword', {
      id: 'req-1',
      secret: 'secret-1',
      password: 'blue-kite-42',
    });
  });

  it('explains an expired link kindly', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'post').mockRejectedValue(new OperationOutcomeError(badRequest('Expired')));
    const user = userEvent.setup();
    renderWithProviders(<SetPasswordPage />, { medplum, url, path });

    await user.type(screen.getByLabelText(/New password/), 'blue-kite-42');
    await user.type(screen.getByLabelText(/Type it again/), 'blue-kite-42');
    await user.click(screen.getByRole('button', { name: 'Save and sign in' }));

    expect(await screen.findByText(/This link has expired/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Go to sign in' })).toBeDefined();
  });
});
