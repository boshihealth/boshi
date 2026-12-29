import type { LoginState } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App.tsx';
import { renderWithProviders } from '../test-utils.tsx';
import { ReconnectPage } from './ReconnectPage.tsx';

const login = {
  accessToken: 'a',
  refreshToken: 'r',
  project: { reference: 'Project/1' },
  profile: { reference: 'Practitioner/1' },
} as LoginState;

/** The app on a device where nobody's profile is loaded. */
function open(saved: LoginState | undefined) {
  const medplum = new MockClient({ profile: null });
  vi.spyOn(medplum, 'getActiveLogin').mockReturnValue(saved);
  const retry = vi.spyOn(medplum, 'get').mockRejectedValue(new Error('offline'));
  const relogin = vi.spyOn(medplum, 'setActiveLogin');
  const forget = vi.spyOn(medplum, 'clearActiveLogin');
  renderWithProviders(<App />, { medplum });
  return { retry, relogin, forget };
}

describe('opening the app when the server is out of reach', () => {
  it('says so and tries again, instead of asking for the password', async () => {
    const user = userEvent.setup();
    const { retry, relogin, forget } = open(login);
    expect(await screen.findByRole('heading', { name: "Can't reach Boshi" })).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(retry).toHaveBeenCalledWith('auth/me', { cache: 'no-cache' });
    });
    expect(forget).not.toHaveBeenCalled();
    // That would reload Boshi in every other tab.
    expect(relogin).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Sign in again' }));
    expect(forget).toHaveBeenCalled();
  });

  it('opens the app once the server answers', async () => {
    const user = userEvent.setup();
    const medplum = new MockClient({ profile: null });
    vi.spyOn(medplum, 'get').mockResolvedValue({});
    const onReached = vi.fn();
    renderWithProviders(<ReconnectPage onReached={onReached} />, { medplum });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(onReached).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the sign-in page when nobody is signed in', async () => {
    open(undefined);
    expect(await screen.findByLabelText(/Password/)).toBeDefined();
    expect(screen.queryByText("Can't reach Boshi")).toBeNull();
  });
});
