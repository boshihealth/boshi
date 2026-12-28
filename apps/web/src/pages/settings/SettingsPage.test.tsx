import { isUsageDataOn } from '@boshi/fhir-model';
import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test-utils.tsx';
import { ImportExportPage } from './ImportExportPage.tsx';
import { SettingsPage } from './SettingsPage.tsx';
import { UpdatesPage } from './UpdatesPage.tsx';

// Family, people and patient portals are built and tested separately.
vi.mock('./FamilySettings.tsx', () => ({ FamilySettings: () => <h3>Family</h3> }));
vi.mock('./PeopleSettings.tsx', () => ({ PeopleSettings: () => <h3>People</h3> }));
vi.mock('./BackupSettings.tsx', () => ({ BackupSettings: () => <h3>Backup</h3> }));
vi.mock('./PatientPortals.tsx', () => ({ PatientPortals: () => <h3>Patient portals</h3> }));
vi.mock('./ExportImport.tsx', () => ({ ExportImport: () => <h3>Export and import</h3> }));
// MockClient has no capability statement to read the server version from.
vi.mock('../../settings/serverInfo.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../settings/serverInfo.ts')>()),
  getMedplumVersion: () => Promise.resolve('5.3.1'),
}));

function adminClient() {
  const medplum = new MockClient();
  vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(true);
  return medplum;
}

describe('SettingsPage', () => {
  it('shows every section, with the server version', async () => {
    renderWithProviders(<SettingsPage />, { medplum: adminClient() });
    expect(screen.getByRole('heading', { name: 'Household' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Family' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'People' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Patient portals' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Usage data' })).toBeDefined();
    await userEvent.click(await screen.findByRole('button', { name: 'What is never sent' }));
    expect(await screen.findByText('Health information of any kind')).toBeDefined();
    expect(await screen.findByText('5.3.1')).toBeDefined();
  });

  it('lets an admin rename the household', async () => {
    const medplum = adminClient();
    renderWithProviders(<SettingsPage />, { medplum });
    const input = screen.getByLabelText(/Household name/);
    await userEvent.clear(input);
    await userEvent.type(input, 'Doe Family');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const project = await medplum.readResource('Project', '123', { cache: 'no-cache' });
      expect(project.name).toBe('Doe Family');
    });
  });

  it('lets an admin turn usage data off', async () => {
    const medplum = adminClient();
    renderWithProviders(<SettingsPage />, { medplum });
    const toggle = await screen.findByRole('switch', { name: /Send anonymous usage data/ });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await userEvent.click(toggle);
    await waitFor(async () => {
      const project = await medplum.readResource('Project', '123', { cache: 'no-cache' });
      expect(isUsageDataOn(project)).toBe(false);
    });
  });

  it('is read-only for someone who is not a household admin', async () => {
    renderWithProviders(<SettingsPage />);
    expect(screen.queryByLabelText(/Household name/)).toBeNull();
    expect(screen.getByText('Only a household admin can rename the household.')).toBeDefined();
    const toggle = await screen.findByRole('switch', { name: /Send anonymous usage data/ });
    expect((toggle as HTMLInputElement).disabled).toBe(true);
  });
});

describe('ImportExportPage', () => {
  it('has records for everyone, and backups for admins', () => {
    const page = renderWithProviders(<ImportExportPage />);
    expect(screen.getByRole('heading', { name: 'Export and import' })).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Backup' })).toBeNull();
    page.unmount();
    renderWithProviders(<ImportExportPage />, { medplum: adminClient() });
    expect(screen.getByRole('heading', { name: 'Backup' })).toBeDefined();
  });
});

describe('UpdatesPage', () => {
  it('shows everyone the versions and licences', async () => {
    renderWithProviders(<UpdatesPage />);
    expect(await screen.findByText('5.3.1')).toBeDefined();
    expect(screen.getByText('A household admin can check for updates here.')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Open-source licences' }).getAttribute('href')).toBe(
      '/licenses.txt',
    );
  });
});
