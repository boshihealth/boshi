import { DocumentTypes } from '@boshi/fhir-model';
import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { DocumentReference } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { loadProviderNames, type ProviderName } from '../../care-team/providers.ts';
import {
  documentDetails,
  withDocumentDetails,
  type DocumentDetails,
} from '../../member/documents.ts';
import { DocumentDetailsFields } from './DocumentDetailsFields.tsx';

interface EditDocumentModalProps {
  doc: DocumentReference;
  onClose: () => void;
  onSaved: (doc: DocumentReference) => void;
}

/**
 * Change what a document is called, its type, date and who it is from. The file itself is never
 * changed (ADR-018); the DocumentReference is updated in place, so its history keeps the old
 * details. Mount it only while open.
 */
export function EditDocumentModal({ doc, onClose, onSaved }: EditDocumentModalProps) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const [details, setDetails] = useState<DocumentDetails>(() => documentDetails(doc));
  const [providers, setProviders] = useState<ProviderName[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const fileName = doc.content[0]?.attachment.title;

  useEffect(() => {
    let cancelled = false;
    loadProviderNames(medplum)
      .then((names) => {
        if (!cancelled) {
          setProviders(names);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  async function save() {
    if (!DocumentTypes.some((t) => t.code === details.typeCode)) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      const saved = await medplum.updateResource(withDocumentDetails(doc, details, providers));
      notifications.show({ message: 'Document details saved.' });
      onSaved(saved);
    } catch {
      setSaving(false);
      setSaveError("We couldn't save these changes. Check your connection and try again.");
    }
  }

  return (
    <Modal opened onClose={onClose} title="Edit document details" fullScreen={phone}>
      <Stack>
        {fileName && (
          <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            File: {fileName}. The file itself stays exactly as it is.
          </Text>
        )}
        <DocumentDetailsFields
          value={details}
          onChange={setDetails}
          providerNames={providers.map((p) => p.label)}
          fileName={fileName}
          showErrors={showErrors}
        />
        {saveError && <Alert color="red">{saveError}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
