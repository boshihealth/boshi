import { Stack, Text, Title } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { canChangeSettings } from '../../settings/household.ts';
import { AboutServer } from './AboutServer.tsx';
import { BackupSettings } from './BackupSettings.tsx';
import { ExportImport } from './ExportImport.tsx';
import { HouseholdSettings } from './HouseholdSettings.tsx';
import { MyHouseholds } from './MyHouseholds.tsx';
import { PatientPortals } from './PatientPortals.tsx';
import { PeopleSettings } from './PeopleSettings.tsx';
import { SettingsSection } from './SettingsSection.tsx';
import { UsageDataSettings } from './UsageDataSettings.tsx';

/** Every setting in one place (ADR-016). Only household admins can change things. */
export function SettingsPage() {
  const medplum = useMedplum();
  const canEdit = canChangeSettings(medplum);
  return (
    <Stack>
      <div>
        <Title order={2}>Settings</Title>
        {!canEdit && (
          <Text c="dimmed">You can look, but only a household admin can change settings.</Text>
        )}
      </div>
      <HouseholdSettings canEdit={canEdit} />
      <MyHouseholds />
      <SettingsSection>
        <PeopleSettings />
      </SettingsSection>
      {canEdit && <PatientPortals />}
      <ExportImport />
      {canEdit && <BackupSettings />}
      <UsageDataSettings canEdit={canEdit} />
      <AboutServer />
    </Stack>
  );
}
