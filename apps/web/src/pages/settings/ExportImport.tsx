import { Button, Group } from '@mantine/core';
import { IconDownload, IconUpload } from '@tabler/icons-react';
import { useState } from 'react';
import { ExportModal } from './ExportModal.tsx';
import { ImportModal } from './ImportModal.tsx';
import { SettingsSection } from './SettingsSection.tsx';

/** Taking records out as a file, and bringing them in from one (ADR-011). */
export function ExportImport() {
  const [open, setOpen] = useState<'export' | 'import'>();
  const close = () => {
    setOpen(undefined);
  };
  return (
    <SettingsSection
      title="Export and import"
      description="Download health records as a file you can keep or take to another app, or add records from one."
    >
      <Group gap="sm">
        <Button
          variant="default"
          leftSection={<IconDownload size={18} />}
          onClick={() => {
            setOpen('export');
          }}
        >
          Export records
        </Button>
        <Button
          variant="default"
          leftSection={<IconUpload size={18} />}
          onClick={() => {
            setOpen('import');
          }}
        >
          Import records
        </Button>
      </Group>
      {open === 'export' && <ExportModal onClose={close} />}
      {open === 'import' && <ImportModal onClose={close} />}
    </SettingsSection>
  );
}
