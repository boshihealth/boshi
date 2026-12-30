import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils.tsx';
import { SignInPage } from './SignInPage.tsx';

const membership = (id: string, projectId: string, name: string) => ({
  resourceType: 'ProjectMembership' as const,
  id,
  project: { reference: `Project/${projectId}`, display: name },
  user: { reference: 'User/u1' },
  profile: { reference: `Patient/${id}` },
});

afterEach(() => {
  localStorage.clear();
});

async function signInAs(medplum: MockClient) {
  const user = userEvent.setup();
  renderWithProviders(<SignInPage onFirstRun={() => undefined} />, { medplum });
  await user.type(screen.getByLabelText(/Email/), 'jane@example.com');
  await user.type(screen.getByLabelText(/Password/), 'blue-kite-42');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  return user;
}

describe('SignInPage', () => {
  it('asks which household when the person is in several, and opens the one they pick', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'startLogin').mockResolvedValue({
      login: 'l1',
      memberships: [
        membership('m-admin', 'p-admin', 'Super Admin'),
        membership('m-doe', 'p-doe', 'Doe Family'),
        membership('m-lee', 'p-lee', 'Lee Family'),
      ],
    });
    const post = vi.spyOn(medplum, 'post').mockResolvedValue({ login: 'l1', code: 'c1' });
    vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
    localStorage.setItem('boshi.lastHousehold', 'p-lee');

    const user = await signInAs(medplum);

    expect(await screen.findByText('Which household?')).toBeDefined();
    expect(screen.queryByText('Super Admin')).toBeNull();
    expect(screen.getByText('Opened last time')).toBeDefined();
    const rows = screen.getAllByRole('button').map((b) => b.textContent);
    expect(rows[0]).toContain('Lee Family');
    await user.click(screen.getByRole('button', { name: /Doe Family/ }));
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith('auth/profile', { login: 'l1', profile: 'm-doe' });
    });
  });

  it('goes straight in with one household', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'startLogin').mockResolvedValue({ login: 'l1', code: 'c1' });
    const processCode = vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
    await signInAs(medplum);
    await waitFor(() => {
      expect(processCode).toHaveBeenCalledWith('c1');
    });
    expect(screen.queryByText('Which household?')).toBeNull();
  });

  it('opens the person’s own record', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'startLogin').mockResolvedValue({ login: 'l1', code: 'c1' });
    vi.spyOn(medplum, 'processCode').mockResolvedValue({} as never);
    vi.spyOn(medplum, 'getProfile').mockReturnValue({
      resourceType: 'Patient',
      id: 'sam',
    });
    const user = userEvent.setup();
    renderWithProviders(
      <Routes>
        <Route path="/" element={<SignInPage onFirstRun={() => undefined} />} />
        <Route path="/members/sam/summary" element={<p>Sam’s summary</p>} />
      </Routes>,
      { medplum },
    );
    await user.type(screen.getByLabelText(/Email/), 'sam@example.com');
    await user.type(screen.getByLabelText(/Password/), 'blue-kite-42');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Sam’s summary')).toBeDefined();
  });
});
