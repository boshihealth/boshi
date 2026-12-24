import {
  Accordion,
  Alert,
  Anchor,
  Avatar,
  Badge,
  Button,
  Group,
  Loader,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import type { DocumentReference } from '@medplum/fhirtypes';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ageInYears, formatBirthDate, memberDisplayName } from '../../household.ts';
import { isCurrentDocument } from '../../member/documents.ts';
import {
  allergyItem,
  conditionItem,
  documentItem,
  immunizationItem,
  medicationItem,
  sortNewestFirst,
  visionItem,
  type RecordItem,
} from '../../member/records.ts';
import { DocumentViewer } from './DocumentViewer.tsx';
import { RecordList } from './RecordList.tsx';
import { UploadDocumentModal } from './UploadDocumentModal.tsx';
import { useMemberRecord, type Loaded, type MemberRecord } from './useMemberRecord.ts';
import { VisionPrescriptionModal } from './VisionPrescriptionModal.tsx';

/** One family member's record: who they are, what's on file, and ways to add to it. */
export function MemberPage() {
  const { id } = useParams();
  const { record, error, reload } = useMemberRecord(id);
  const [open, setOpen] = useState<'upload' | 'vision'>();

  if (error) {
    return (
      <Stack>
        <BackLink />
        <Alert color="red">{error}</Alert>
      </Stack>
    );
  }
  if (!record) {
    return (
      <Stack>
        <BackLink />
        <Loader />
      </Stack>
    );
  }

  const { patient } = record;
  const name = memberDisplayName(patient);
  const firstName = patient.name?.[0]?.given?.[0] ?? name;
  const age = ageInYears(patient.birthDate);
  const close = () => {
    setOpen(undefined);
  };
  const saved = () => {
    setOpen(undefined);
    reload();
  };

  return (
    <Stack>
      <BackLink />
      <Group wrap="nowrap">
        <Avatar color="grape" radius="xl" size="lg">
          {name.charAt(0)}
        </Avatar>
        <div>
          <Title order={2}>{name}</Title>
          <Text c="dimmed" size="sm">
            {patient.birthDate
              ? `${String(age)} years old · Born ${formatBirthDate(patient.birthDate)}`
              : 'Birth date not added'}
          </Text>
        </div>
      </Group>
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
        <Button
          onClick={() => {
            setOpen('upload');
          }}
        >
          Upload a document
        </Button>
        <Button
          variant="light"
          onClick={() => {
            setOpen('vision');
          }}
        >
          Add a glasses prescription
        </Button>
      </SimpleGrid>
      <RecordSections record={record} />
      {open === 'upload' && (
        <UploadDocumentModal
          patient={patient}
          firstName={firstName}
          onClose={close}
          onUploaded={saved}
        />
      )}
      {open === 'vision' && (
        <VisionPrescriptionModal
          patient={patient}
          firstName={firstName}
          onClose={close}
          onSaved={saved}
        />
      )}
    </Stack>
  );
}

function BackLink() {
  return (
    <Anchor component={Link} to="/" size="sm">
      ← Back to family
    </Anchor>
  );
}

function simple<T>(
  value: string,
  label: string,
  loaded: Loaded<T>,
  toItem: (r: T) => RecordItem,
  empty: string,
) {
  const list = loaded.ok ? sortNewestFirst(loaded.items.map(toItem)) : [];
  return {
    value,
    label,
    count: list.length,
    body: <RecordList items={list} empty={empty} error={loaded.ok ? undefined : loaded.error} />,
  };
}

function RecordSections({ record }: { record: MemberRecord }) {
  const sections: { value: string; label: string; count: number; body: ReactNode }[] = [
    {
      value: 'documents',
      label: 'Documents',
      count: record.documents.ok ? record.documents.items.filter(isCurrentDocument).length : 0,
      body: <DocumentsSection documents={record.documents} />,
    },
    simple('medicines', 'Medicines', record.medicines, medicationItem, 'No medicines yet.'),
    simple('vaccines', 'Vaccines', record.vaccines, immunizationItem, 'No vaccines yet.'),
    simple('allergies', 'Allergies', record.allergies, allergyItem, 'No allergies recorded.'),
    simple('conditions', 'Conditions', record.conditions, conditionItem, 'No conditions recorded.'),
    simple(
      'vision',
      'Glasses & contacts',
      record.vision,
      visionItem,
      'No glasses or contact lens prescriptions yet.',
    ),
  ];
  return (
    <Accordion multiple defaultValue={['documents']} variant="separated">
      {sections.map((s) => (
        <Accordion.Item key={s.value} value={s.value}>
          <Accordion.Control>
            <Group justify="space-between" pr="xs" wrap="nowrap">
              <Text fw={600}>{s.label}</Text>
              <Badge variant="light" color={s.count > 0 ? 'grape' : 'gray'} circle>
                {s.count}
              </Badge>
            </Group>
          </Accordion.Control>
          <Accordion.Panel>{s.body}</Accordion.Panel>
        </Accordion.Item>
      ))}
    </Accordion>
  );
}

/** Current documents, newest first; replaced ones (ADR-017) are one tap away. */
function DocumentsSection({ documents }: { documents: Loaded<DocumentReference> }) {
  const [showOlder, setShowOlder] = useState(false);
  const [viewing, setViewing] = useState<DocumentReference>();
  if (!documents.ok) {
    return <RecordList items={[]} empty="" error={documents.error} />;
  }
  const visible = documents.items.filter((d) => d.status !== 'entered-in-error');
  const current = visible.filter(isCurrentDocument);
  const older = visible.length - current.length;
  return (
    <Stack gap="xs">
      <RecordList
        items={sortNewestFirst((showOlder ? visible : current).map(documentItem))}
        empty="No documents yet. Upload a PDF, a photo of a paper record, or a CCD."
        onOpen={(docId) => {
          setViewing(documents.items.find((d) => d.id === docId));
        }}
      />
      {older > 0 && (
        <Anchor
          component="button"
          size="sm"
          onClick={() => {
            setShowOlder(!showOlder);
          }}
        >
          {showOlder
            ? 'Hide older versions'
            : `Show ${String(older)} older ${older === 1 ? 'version' : 'versions'}`}
        </Anchor>
      )}
      {viewing && (
        <DocumentViewer
          key={viewing.id}
          doc={viewing}
          onClose={() => {
            setViewing(undefined);
          }}
        />
      )}
    </Stack>
  );
}
