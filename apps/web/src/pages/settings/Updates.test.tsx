import { MockClient } from '@medplum/mock';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayout } from '../../AppLayout.tsx';
import { callAccounts } from '../../people/accounts-api.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { ReleaseNotes } from './ReleaseNotes.tsx';
import { Updates } from './Updates.tsx';

vi.mock('../../people/accounts-api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../people/accounts-api.ts')>()),
  callAccounts: vi.fn(),
}));

const page = 'https://github.com/boshihealth/boshi/releases';
const newer = {
  version: '0.2.0',
  notes: 'Better charts\n<img src="x" alt="sneaky"> [link](https://elsewhere.example)',
  url: `${page}/tag/v0.2.0`,
};
const none = {
  enabled: true,
  current: '0.1.0',
  checkedAt: '2026-12-27T12:00:00Z',
  releases: [{ version: '0.1.0', notes: 'The first one', url: `${page}/tag/v0.1.0` }],
};
const some = { ...none, newer, releases: [newer, ...none.releases] };

const client = (admin: boolean) => {
  const medplum = new MockClient();
  vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(admin);
  return medplum;
};
const answer = (get: object, check?: object) => {
  vi.mocked(callAccounts).mockImplementation((_medplum, _method, path) =>
    path === '/updates'
      ? Promise.resolve(get)
      : check && path === '/updates/check'
        ? Promise.resolve(check)
        : Promise.reject(new Error('Not in this test')),
  );
};

beforeEach(() => {
  vi.mocked(callAccounts).mockReset();
});

describe('Updates', () => {
  it('shows a newer version and the command', async () => {
    answer(some);
    renderWithProviders(<Updates />, { medplum: client(true) });
    expect(await screen.findByText('Boshi 0.2.0 is available')).toBeDefined();
    expect(screen.getByText('./boshi update')).toBeDefined();
  });

  it('looks when asked, and says so if GitHub can’t be reached', async () => {
    answer(none, { ...some, reached: true });
    renderWithProviders(<Updates />, { medplum: client(true) });
    expect(await screen.findByText('Boshi is up to date.')).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('Boshi 0.2.0 is available')).toBeDefined();
    answer(none, { ...none, reached: false });
    await userEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/can’t be reached/)).toBeDefined();
  });

  it('has no button when the server has the check turned off', async () => {
    answer({ enabled: false, current: '0.1.0', releases: [] });
    renderWithProviders(<Updates />, { medplum: client(true) });
    expect(await screen.findByText(/turned off on this server/)).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ReleaseNotes', () => {
  it('lists each version, with its notes as plain text only', async () => {
    answer(some);
    renderWithProviders(<ReleaseNotes />, { medplum: client(true) });
    expect(await screen.findByText(/<img src="x" alt="sneaky"> \[link\]/)).toBeDefined();
    expect(screen.queryByAltText('sneaky')).toBeNull();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([page]);
    expect(screen.getByRole('button', { name: /0\.2\.0.*New/ })).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: /0\.1\.0.*Your version/ }));
    expect(await screen.findByText('The first one')).toBeDefined();
  });

  it('says so before the first release', async () => {
    answer({ ...none, releases: [] });
    renderWithProviders(<ReleaseNotes />, { medplum: client(true) });
    expect(await screen.findByText(/no releases yet/)).toBeDefined();
  });
});

describe('the cog', () => {
  it('shows admins there is an update, with a dot and in its menu', async () => {
    answer(some);
    renderWithProviders(<AppLayout />, { medplum: client(true) });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Settings and sign out. An update is available' }),
    );
    expect(
      await screen.findByRole('menuitem', { name: /Updates.*Version 0\.2\.0 is available/ }),
    ).toBeDefined();
  });

  it('shows others only the version, and never asks for them', async () => {
    answer(some);
    renderWithProviders(<AppLayout />, { medplum: client(false) });
    await userEvent.click(await screen.findByRole('button', { name: 'Settings and sign out' }));
    expect(await screen.findByRole('menuitem', { name: /Updates.*Version \d/ })).toBeDefined();
    expect(vi.mocked(callAccounts).mock.calls.map((call) => call[2])).not.toContain('/updates');
  });

  it('says when Boshi is up to date', async () => {
    answer(none);
    renderWithProviders(<AppLayout />, { medplum: client(true) });
    await userEvent.click(await screen.findByRole('button', { name: 'Settings and sign out' }));
    expect(
      await screen.findByRole('menuitem', { name: /Updates.*Up to date \(0\.1\.0\)/ }),
    ).toBeDefined();
  });
});
