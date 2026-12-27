import {
  parseRecordsFile,
  RecordsFileError,
  type ParsedFile,
  type SourcePatient,
} from '@boshi/phr';
import { Alert, Button, FileInput, Group, Progress, Select, Stack, Text } from '@mantine/core';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { formatBirthDate, memberDisplayName } from '../../household.ts';
import { useMembers } from '../../members/MembersContext.tsx';
import { importRecords, type ImportCounts } from '../../transfer/import-records.ts';
import { kindsOf } from '../../transfer/record-kinds.ts';
import { countUse } from '../../settings/usage.ts';

/** "Jane Doe, born Apr 30, 2018" */
const describe = (name: string, birthDate: string | undefined) =>
  birthDate ? `${name}, born ${formatBirthDate(birthDate)}` : name;

/** The member who is clearly the person in the file: the same record, or the same name and birthday. */
function sameMember(person: SourcePatient | undefined, members: Patient[]): Patient | undefined {
  const name = person?.name.toLowerCase();
  return (
    members.find((m) => m.id && m.id === person?.resource.id) ??
    members.find(
      (m) =>
        m.birthDate &&
        m.birthDate === person?.birthDate &&
        memberDisplayName(m).toLowerCase() === name,
    )
  );
}

const records = (n: number) => `${String(n)} ${n === 1 ? 'record' : 'records'}`;

/** Adds the records in a FHIR file to one member. */
export function ImportModal({ onClose }: { onClose: () => void }) {
  const medplum = useMedplum();
  const { members = [] } = useMembers();
  const [file, setFile] = useState<{ name: string; parsed: ParsedFile }>();
  const [picked, setPicked] = useState<File | null>(null);
  const [personKey, setPersonKey] = useState<string | null>(null);
  const [memberId, setMemberId] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [counts, setCounts] = useState<ImportCounts>();
  const busy = progress !== undefined;

  const people = file?.parsed.patients ?? [];
  const person = people.find((p) => p.key === personKey);
  const member = members.find((m) => m.id === memberId);
  const differs =
    person?.birthDate && member?.birthDate && person.birthDate !== member.birthDate
      ? `The file is for ${describe(person.name, person.birthDate)}, but ${describe(memberDisplayName(member), member.birthDate)}. Check that this is the right person.`
      : undefined;

  function choosePerson(key: string | null, list = people) {
    setPersonKey(key);
    setMemberId(
      sameMember(
        list.find((p) => p.key === key),
        members,
      )?.id ?? null,
    );
  }

  async function read(chosen: File | null) {
    setPicked(chosen);
    setFile(undefined);
    setError(undefined);
    choosePerson(null);
    if (!chosen) {
      return;
    }
    try {
      const parsed = parseRecordsFile(await chosen.text());
      setFile({ name: chosen.name, parsed });
      const [first] = parsed.patients;
      if (first && parsed.patients.length === 1) {
        choosePerson(first.key, parsed.patients);
      }
    } catch (err) {
      setError(err instanceof RecordsFileError ? err.message : "We couldn't read this file.");
    }
  }

  async function run() {
    if (!file) {
      setError('Choose a file first.');
      return;
    }
    if (people.length > 0 && !person) {
      setError('Choose whose records in the file to import.');
      return;
    }
    if (!member) {
      setError('Choose who to add the records to.');
      return;
    }
    setError(undefined);
    setProgress({ done: 0, total: 0 });
    try {
      setCounts(
        await importRecords(medplum, {
          file: file.parsed,
          fileName: file.name,
          sourcePatient: person?.key,
          member,
          onProgress: (done, total) => {
            setProgress({ done, total });
          },
        }),
      );
      countUse('settings.import');
    } catch {
      setError(
        "The import stopped before it finished. Records saved so far are kept. Import the same file again to carry on; it won't add copies.",
      );
    } finally {
      setProgress(undefined);
    }
  }

  if (counts && member) {
    return (
      <Modal opened onClose={onClose} title="Import records">
        <Stack>
          <Text>
            Added {records(counts.added)} to {memberDisplayName(member)}.
          </Text>
          {counts.updated > 0 && <Text>Updated {records(counts.updated)}.</Text>}
          {counts.unchanged > 0 && <Text>{records(counts.unchanged)} already here.</Text>}
          {counts.skipped > 0 && (
            <Text c="dimmed">
              Left out {records(counts.skipped)} that belong to someone else or aren&apos;t health
              records.
            </Text>
          )}
          {counts.notSaved.length > 0 && (
            <Alert color="yellow">
              {records(counts.notSaved.length)} couldn&apos;t be saved, because the server
              didn&apos;t accept what&apos;s in them ({kindsOf(counts.notSaved)}). Keep the file if
              you need them.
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
    <Modal
      opened
      onClose={onClose}
      title="Import records"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <Stack>
        <Text size="sm" c="dimmed">
          Add records from a file you exported from Boshi, another health app or a patient portal.
          Importing the same file again won&apos;t add copies.
        </Text>
        {/* No `accept`: phones grey out .phr and .ndjson files, which they don't know. */}
        <FileInput
          label="File"
          description=".json, .ndjson or .phr"
          placeholder="Choose a file"
          value={picked}
          onChange={(f) => void read(f)}
          disabled={busy}
          clearable
        />
        {file && (
          <>
            <Text size="sm">
              {people.length === 1 && person
                ? `This file has records for ${describe(person.name, person.birthDate)}.`
                : people.length === 0
                  ? "This file doesn't say whose records these are."
                  : `This file has records for ${String(people.length)} people. Import one person at a time.`}
            </Text>
            {file.parsed.unreadLines.length > 0 && (
              <Alert color="yellow">
                {file.parsed.unreadLines.length === 1
                  ? "1 line in this file couldn't be read and will be left out."
                  : `${String(file.parsed.unreadLines.length)} lines in this file couldn't be read and will be left out.`}
              </Alert>
            )}
            {people.length > 1 && (
              <Select
                label="Whose records?"
                placeholder="Choose"
                value={personKey}
                onChange={(key) => {
                  choosePerson(key);
                }}
                allowDeselect={false}
                disabled={busy}
                data={people.map((p) => ({ value: p.key, label: describe(p.name, p.birthDate) }))}
              />
            )}
            <Select
              label="Add them to"
              placeholder="Choose a family member"
              value={memberId}
              onChange={setMemberId}
              allowDeselect={false}
              disabled={busy}
              data={members.map((m) => ({ value: m.id ?? '', label: memberDisplayName(m) }))}
            />
            {differs && <Alert color="yellow">{differs}</Alert>}
          </>
        )}
        {progress && (
          <div>
            <Progress
              value={progress.total > 0 ? (progress.done / progress.total) * 100 : 0}
              aria-label="Import progress"
              animated
            />
            <Text size="sm" c="dimmed" mt={4}>
              Saving records. Keep this page open.
            </Text>
          </div>
        )}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!file} onClick={() => void run()}>
            Import
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
