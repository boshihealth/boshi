import { Stack, Text, Title } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { canChangeSettings } from '../../settings/household.ts';
import { AboutServer } from './AboutServer.tsx';
import { ReleaseNotes } from './ReleaseNotes.tsx';
import { SettingsSection } from './SettingsSection.tsx';
import { Updates } from './Updates.tsx';

/** Whether there is a newer Boshi, what each version changed, and what runs here (ADR-025). */
export function UpdatesPage() {
  const medplum = useMedplum();
  return (
    <Stack>
      <Title order={2}>Updates</Title>
      <SettingsSection>
        {canChangeSettings(medplum) ? (
          <Updates />
        ) : (
          <Text size="sm">A household admin can check for updates here.</Text>
        )}
      </SettingsSection>
      <ReleaseNotes />
      <AboutServer />
    </Stack>
  );
}
