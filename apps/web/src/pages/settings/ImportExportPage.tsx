import { Stack, Title } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { canChangeSettings } from '../../settings/household.ts';
import { BackupSettings } from './BackupSettings.tsx';
import { ExportImport } from './ExportImport.tsx';

/** Everything that takes data out of Boshi, or brings it in, as a file. In the cog menu. */
export function ImportExportPage() {
  const medplum = useMedplum();
  return (
    <Stack>
      <Title order={2}>Import & Export</Title>
      <ExportImport />
      {canChangeSettings(medplum) && <BackupSettings />}
    </Stack>
  );
}
