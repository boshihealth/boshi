import { toNdjson } from '@boshi/phr';
import { Alert, Button, Group, Radio, Select, Stack, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { memberDisplayName } from '../../household.ts';
import { useMembers } from '../../members/MembersContext.tsx';
import { exportRecords, type ExportResult } from '../../transfer/export-records.ts';
import { saveFile } from '../../transfer/files.ts';
import { countUse } from '../../settings/usage.ts';

const EVERYONE = 'everyone';

/** "boshi-jane-doe-2026-12-24.json" */
function exportFileName(who: string, extension: string, today = new Date()): string {
  const slug = who
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${String(today.getFullYear())}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  return `boshi-${slug || 'records'}-${date}.${extension}`;
}

/** Downloads one member's records, or the whole household's, as a file. */
export function ExportModal({ onClose }: { onClose: () => void }) {
  const medplum = useMedplum();
  const { members = [] } = useMembers();
  const [who, setWho] = useState<string | null>(null);
  const [format, setFormat] = useState('json');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<ExportResult>();
  // With one member there is nothing to choose.
  const chosenId = who ?? (members.length === 1 ? members[0]?.id : undefined);
  const chosen = chosenId === EVERYONE ? members : members.filter((m) => m.id === chosenId);

  async function run() {
    const [first] = chosen;
    if (!first) {
      setError('Choose whose records to export.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const household = medplum.getProject()?.name;
      const done = await exportRecords(medplum, chosen, household);
      const name = chosenId === EVERYONE ? (household ?? 'household') : memberDisplayName(first);
      if (format === 'phr') {
        saveFile(toNdjson(done.bundle), exportFileName(name, 'phr'), 'application/x-ndjson');
      } else {
        saveFile(
          JSON.stringify(done.bundle, null, 2),
          exportFileName(name, 'json'),
          'application/fhir+json',
        );
      }
      countUse('settings.export');
      setResult(done);
    } catch (err) {
      setError(
        err instanceof Error && err.message.startsWith("We couldn't read the file")
          ? err.message
          : "We couldn't export the records. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <Modal opened onClose={onClose} title="Export records">
        <Stack>
          <Text>
            Your file has {result.count} {result.count === 1 ? 'record' : 'records'}. Look for it in
            your downloads.
          </Text>
          {result.notAllowed.length > 0 && (
            <Alert color="yellow">
              Some kinds of records were left out because your login can&apos;t see them:{' '}
              {result.notAllowed.join(', ')}.
            </Alert>
          )}
          <Group justify="flex-end">
            <Button onClick={onClose}>Done</Button>
          </Group>
        </Stack>
      </Modal>
    );
  }
  return (
    <Modal opened onClose={onClose} title="Export records">
      <Stack>
        {members.length !== 1 && (
          <Select
            label="Whose records?"
            placeholder="Choose"
            value={who}
            onChange={setWho}
            allowDeselect={false}
            data={[
              ...members.map((m) => ({ value: m.id ?? '', label: memberDisplayName(m) })),
              ...(members.length > 1
                ? [{ value: EVERYONE, label: 'Everyone in the household' }]
                : []),
            ]}
          />
        )}
        <Radio.Group label="Kind of file" value={format} onChange={setFormat}>
          <Stack gap="xs" mt={6}>
            <Radio
              value="json"
              label="FHIR file (.json)"
              description="Best for most apps, and for importing into Boshi."
            />
            <Radio
              value="phr"
              label="Personal Health Record file (.phr)"
              description="HL7's new format for personal records, still a draft."
            />
          </Stack>
        </Radio.Group>
        <Alert color="yellow">
          The file isn&apos;t locked: anyone who has it can read it. It includes hidden records,
          notes and documents. Keep it somewhere safe.
        </Alert>
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void run()}>
            Export
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
