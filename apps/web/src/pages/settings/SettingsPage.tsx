import { Stack, Text, Title } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { myPatientId } from '../../households/linked.ts';
import { canChangeSettings } from '../../settings/household.ts';
import { AboutServer } from './AboutServer.tsx';
import { FamilySettings } from './FamilySettings.tsx';
import { HouseholdSettings } from './HouseholdSettings.tsx';
import { PatientPortals } from './PatientPortals.tsx';
import { PeopleSettings } from './PeopleSettings.tsx';
import { SettingsSection } from './SettingsSection.tsx';
import { UsageDataSettings } from './UsageDataSettings.tsx';

/**
 * The household's settings in one place (ADR-016). Only household admins can change them; what is
 * someone's own (their login, their households, their patient portal) is there for everyone.
 */
export function SettingsPage() {
  const medplum = useMedplum();
  const canEdit = canChangeSettings(medplum);
  // Portals and users load the family themselves: start them again when it changes.
  const [familyKey, setFamilyKey] = useState(0);
  return (
    <Stack>
      <div>
        <Title order={2}>Settings</Title>
        {!canEdit && (
          <Text c="dimmed">Only a household admin can change the household’s settings.</Text>
        )}
      </div>
      <HouseholdSettings
        canEdit={canEdit}
        onUsersChanged={() => {
          setFamilyKey((k) => k + 1);
        }}
      />
      {canEdit && (
        <FamilySettings
          onChanged={() => {
            setFamilyKey((k) => k + 1);
          }}
        />
      )}
      {(canEdit || myPatientId(medplum)) && <PatientPortals key={`portals-${String(familyKey)}`} />}
      <SettingsSection>
        <PeopleSettings key={`users-${String(familyKey)}`} />
      </SettingsSection>
      <UsageDataSettings canEdit={canEdit} />
      <AboutServer />
    </Stack>
  );
}
