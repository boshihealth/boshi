import { DocumentTypes } from '@boshi/fhir-model';
import {
  Alert,
  Button,
  FileButton,
  Group,
  Modal,
  NativeSelect,
  Progress,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { ContentType, createReference } from '@medplum/core';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { parseTypedDate } from '../../household.ts';
import { detectCda, isXmlFile, type CdaInfo } from '../../member/ccda.ts';
import {
  buildDocumentReference,
  checkUploadFile,
  formatFileSize,
  UPLOAD_ACCEPT,
} from '../../member/documents.ts';

interface UploadDocumentModalProps {
  patient: Patient;
  firstName: string;
  onClose: () => void;
  onUploaded: () => void;
}

/**
 * Upload a PDF, photo, screenshot or CCD for one member (Key Flow 5). The file is stored as is;
 * a CCD is recognised from its XML and its type, title and date are filled in. Mount it only
 * while open, so each upload starts fresh.
 */
export function UploadDocumentModal({
  patient,
  firstName,
  onClose,
  onUploaded,
}: UploadDocumentModalProps) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string>();
  const [cda, setCda] = useState<CdaInfo>();
  const [typeCode, setTypeCode] = useState('');
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [saveError, setSaveError] = useState<string>();

  async function choose(picked: File | null) {
    setFile(picked);
    if (cda) {
      // The type came from the last file; let the parent choose again.
      setTypeCode('');
    }
    setCda(undefined);
    setSaveError(undefined);
    setFileError(picked ? checkUploadFile(picked) : undefined);
    if (!picked || !isXmlFile(picked)) {
      return;
    }
    const info = detectCda(await picked.text());
    setCda(info);
    if (info) {
      setTypeCode(info.typeCode);
      setTitle((t) => t || (info.title ?? ''));
      setDate((d) => d || (info.date ?? ''));
    }
  }

  async function save() {
    if (!file || fileError || !typeCode) {
      setShowErrors(true);
      return;
    }
    setSaveError(undefined);
    setProgress(0);
    const patientRef = createReference(patient);
    let attachment;
    try {
      attachment = await medplum.createAttachment({
        data: file,
        filename: file.name,
        contentType: cda ? ContentType.CDA_XML : file.type || 'application/octet-stream',
        securityContext: patientRef,
        onProgress: (e: ProgressEvent) => {
          if (e.lengthComputable && e.total > 0) {
            setProgress(Math.round((e.loaded / e.total) * 100));
          }
        },
      });
    } catch {
      setProgress(undefined);
      setSaveError("We couldn't upload this file. Check your connection and try again.");
      return;
    }
    try {
      await medplum.createResource(
        buildDocumentReference({
          patient: patientRef,
          attachment,
          size: file.size,
          typeCode,
          title,
          date,
          ...(cda ? { cdaFormat: cda.format } : {}),
          now: new Date().toISOString(),
        }),
      );
    } catch {
      setProgress(undefined);
      setSaveError("The file was uploaded, but we couldn't file it. Please try again.");
      return;
    }
    notifications.show({ message: `Saved to ${firstName}'s documents.` });
    onUploaded();
  }

  const busy = progress !== undefined;

  return (
    <Modal opened onClose={onClose} title="Upload a document" fullScreen={phone}>
      <Stack>
        <Text size="sm" c="dimmed">
          A PDF, a photo or screenshot of a paper record, or a CCD file from a patient portal. We
          keep the file exactly as it is.
        </Text>
        <div>
          <FileButton onChange={(f) => void choose(f)} accept={UPLOAD_ACCEPT}>
            {(props) => (
              <Button {...props} variant={file ? 'default' : 'filled'} fullWidth disabled={busy}>
                {file ? 'Choose a different file' : 'Choose a file or take a photo'}
              </Button>
            )}
          </FileButton>
          {file && (
            <Text size="sm" mt={6} style={{ overflowWrap: 'anywhere' }}>
              {file.name} ({formatFileSize(file.size)})
            </Text>
          )}
          {showErrors && !file && (
            <Text size="sm" c="red" mt={6}>
              Choose a file first.
            </Text>
          )}
          {fileError && (
            <Text size="sm" c="red" mt={6}>
              {fileError}
            </Text>
          )}
        </div>
        {cda && (
          <Alert color="blue" variant="light">
            {cda.isCcd
              ? 'This is a Continuity of Care Document (a health summary from a portal). We filled in what we could.'
              : 'This is a health document from a portal. We filled in what we could.'}
          </Alert>
        )}
        <NativeSelect
          label="What kind of document is it?"
          value={typeCode}
          onChange={(e) => {
            setTypeCode(e.currentTarget.value);
          }}
          data={[
            { value: '', label: 'Choose one…', disabled: true },
            ...DocumentTypes.map((t) => ({ value: t.code, label: t.label })),
          ]}
          error={showErrors && !typeCode ? 'Choose what kind of document this is.' : undefined}
        />
        <TextInput
          label="Title (optional)"
          placeholder={file?.name ?? 'e.g. Allergy test results'}
          value={title}
          onChange={(e) => {
            setTitle(e.currentTarget.value);
          }}
        />
        <DateInput
          label="Date of the visit or report (optional)"
          placeholder="MM/DD/YYYY"
          valueFormat="MM/DD/YYYY"
          dateParser={parseTypedDate}
          maxDate={new Date()}
          clearable
          value={date || null}
          onChange={(d) => {
            setDate(d ?? '');
          }}
        />
        {busy && (
          <div>
            <Text size="sm">Uploading… {progress > 0 ? `${String(progress)}%` : ''}</Text>
            <Progress value={progress} animated mt={4} />
          </div>
        )}
        {saveError && <Alert color="red">{saveError}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={busy}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
