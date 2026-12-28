import { Stack, Text, Title } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { canChangeSettings } from '../../settings/household.ts';
import { AboutServer } from './AboutServer.tsx';
import { FamilySettings } from './FamilySettings.tsx';
import { HouseholdSettings } from './HouseholdSettings.tsx';
import { MyHouseholds } from './MyHouseholds.tsx';
import { PatientPortals } from './PatientPortals.tsx';
import { PeopleSettings } from './PeopleSettings.tsx';
import { SettingsSection } from './SettingsSection.tsx';
import { UsageDataSettings } from './UsageDataSettings.tsx';

/** The household's settings in one place (ADR-016). Only household admins can change things. */
export function SettingsPage() {
  const medplum = useMedplum();
  const canEdit = canChangeSettings(medplum);
  // People and portals load the family themselves: start them again when it changes.
  const [familyKey, setFamilyKey] = useState(0);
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
      {canEdit && (
        <FamilySettings
          onChanged={() => {
            setFamilyKey((k) => k + 1);
          }}
        />
      )}
      <SettingsSection>
        <PeopleSettings key={familyKey} />
      </SettingsSection>
      {canEdit && <PatientPortals key={familyKey} />}
      <UsageDataSettings canEdit={canEdit} />
      <AboutServer />
    </Stack>
  );
}
