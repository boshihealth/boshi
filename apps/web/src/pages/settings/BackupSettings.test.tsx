import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsApiError } from '../../people/accounts-api.ts';
import {
  downloadBackup,
  loadBackupStatus,
  setBackupPassphrase,
  startBackup,
  suggestBackupPassphrase,
  type BackupStatus,
} from '../../settings/backup-api.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { BackupSettings } from './BackupSettings.tsx';

vi.mock('../../settings/backup-api.ts', () => ({
  loadBackupStatus: vi.fn(),
  startBackup: vi.fn(),
  downloadBackup: vi.fn(),
  suggestBackupPassphrase: vi.fn(),
  setBackupPassphrase: vi.fn(),
}));

const passphraseSetAt = '2026-01-01T12:00:00Z';
const ready: BackupStatus = {
  state: 'ready',
  passphraseSetAt,
  file: 'boshi-backup-20260101-000000.tar',
  size: 2_500_000,
  until: '2026-01-01T01:00:00Z',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('isSecureContext', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('BackupSettings', () => {
  it('makes a backup, then downloads it', async () => {
    vi.mocked(loadBackupStatus)
      .mockResolvedValueOnce({ state: 'none', passphraseSetAt })
      .mockResolvedValue(ready);
    vi.mocked(startBackup).mockResolvedValue({ state: 'making', passphraseSetAt });
    renderWithProviders(<BackupSettings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Make a backup' }));
    expect(await screen.findByText(/Making and checking/)).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();

    expect(await screen.findByText('Backup ready (2.5 MB)', {}, { timeout: 5000 })).toBeDefined();
    expect(screen.getByText(/passphrase you chose on .*2026/)).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(downloadBackup).toHaveBeenCalledOnce();
  }, 10_000);

  it('shows nothing to people who don’t run the server', async () => {
    vi.mocked(loadBackupStatus).mockRejectedValue(new AccountsApiError(403, 'forbidden', 'No.'));
    renderWithProviders(<BackupSettings />);
    await waitFor(() => {
      expect(loadBackupStatus).toHaveBeenCalled();
    });
    expect(screen.queryByText(/backup|No\./i)).toBeNull();
  });

  it('says when a backup failed or has gone, and offers another', async () => {
    vi.mocked(loadBackupStatus).mockResolvedValue({ state: 'failed', passphraseSetAt });
    vi.mocked(startBackup).mockRejectedValue(new Error('That didn’t work.'));
    renderWithProviders(<BackupSettings />);
    expect(await screen.findByText(/didn’t finish/)).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: 'Make a backup' }));
    expect(await screen.findByText('That didn’t work.')).toBeDefined();
  });
});

describe('the backup passphrase', () => {
  async function open(status: BackupStatus, button: string) {
    vi.mocked(loadBackupStatus).mockResolvedValue(status);
    renderWithProviders(<BackupSettings />);
    await userEvent.click(await screen.findByRole('button', { name: button }));
    return within(await screen.findByRole('dialog'));
  }

  it('is chosen before the first backup, which then starts', async () => {
    vi.mocked(setBackupPassphrase).mockResolvedValue({ state: 'none', passphraseSetAt });
    vi.mocked(startBackup).mockResolvedValue({ state: 'making', passphraseSetAt });
    const dialog = await open({ state: 'none' }, 'Make a backup');
    expect(startBackup).not.toHaveBeenCalled();
    expect(dialog.getByText(/nobody can open your backups/)).toBeDefined();

    const save = dialog.getByRole('button', { name: 'Save and make a backup' });
    await userEvent.type(dialog.getByLabelText('New passphrase'), 'too short');
    await userEvent.click(save);
    expect(dialog.getByText('Use at least 16 characters.')).toBeDefined();
    expect(dialog.getByText(/don’t match/)).toBeDefined();
    expect(dialog.getByText(/Save it first/)).toBeDefined();

    await userEvent.type(dialog.getByLabelText('New passphrase'), ' but now longer');
    await userEvent.type(dialog.getByLabelText('Type it again'), 'too short but now longer');
    await userEvent.click(save);
    expect(setBackupPassphrase).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('checkbox', { name: /I’ve saved it/ }));
    await userEvent.click(save);
    expect(await screen.findByText(/Making and checking/)).toBeDefined();
    expect(vi.mocked(setBackupPassphrase).mock.calls[0]?.slice(1)).toEqual([
      'too short but now longer',
      '',
    ]);
  }, 15_000);

  it('can be made for you', async () => {
    vi.mocked(suggestBackupPassphrase).mockResolvedValue('apple-brave-cloud-dream');
    vi.mocked(setBackupPassphrase).mockResolvedValue({ state: 'none', passphraseSetAt });
    vi.mocked(startBackup).mockResolvedValue({ state: 'making', passphraseSetAt });
    const dialog = await open({ state: 'none' }, 'Make a backup');
    await userEvent.click(dialog.getByRole('button', { name: 'Make one for me' }));
    expect(await dialog.findByText('apple-brave-cloud-dream')).toBeDefined();
    await userEvent.click(dialog.getByRole('checkbox', { name: /I’ve saved it/ }));
    await userEvent.click(dialog.getByRole('button', { name: 'Save and make a backup' }));
    expect(await screen.findByText(/Making and checking/)).toBeDefined();
    expect(vi.mocked(setBackupPassphrase).mock.calls[0]?.[1]).toBe('apple-brave-cloud-dream');
  });

  it('is changed with the current one, without starting a backup', async () => {
    vi.mocked(setBackupPassphrase)
      .mockRejectedValueOnce(new Error('That isn’t the current passphrase.'))
      .mockResolvedValue({ state: 'none', passphraseSetAt });
    const dialog = await open(ready, 'Change passphrase');
    expect(dialog.getByText(/Earlier ones still need the old one/)).toBeDefined();
    await userEvent.type(dialog.getByLabelText('New passphrase'), 'another long passphrase');
    await userEvent.type(dialog.getByLabelText('Type it again'), 'another long passphrase');
    await userEvent.click(dialog.getByRole('checkbox', { name: /I’ve saved it/ }));
    const save = dialog.getByRole('button', { name: 'Change passphrase' });
    await userEvent.click(save);
    expect(dialog.getByText('Type the current passphrase.')).toBeDefined();
    await userEvent.type(dialog.getByLabelText('Current passphrase'), 'the first passphrase');
    await userEvent.click(save);
    expect(await dialog.findByText('That isn’t the current passphrase.')).toBeDefined();
    await userEvent.click(save);
    expect(await screen.findByText(/Passphrase changed/)).toBeDefined();
    expect(vi.mocked(setBackupPassphrase).mock.calls[1]?.slice(1)).toEqual([
      'another long passphrase',
      'the first passphrase',
    ]);
    expect(startBackup).not.toHaveBeenCalled();
  }, 15_000);

  it('isn’t asked for on an address others could listen in on', async () => {
    vi.stubGlobal('isSecureContext', false);
    const dialog = await open({ state: 'none' }, 'Make a backup');
    expect(dialog.getByText(/isn’t on a secure address/)).toBeDefined();
    expect(dialog.queryByLabelText('New passphrase')).toBeNull();
  });
});
