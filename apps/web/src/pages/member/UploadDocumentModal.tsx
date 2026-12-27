import { Alert, Button, FileButton, Group, Input, Progress, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { ContentType, createReference } from '@medplum/core';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { loadProviderNames, type ProviderName } from '../../care-team/providers.ts';
import { detectCda, isXmlFile, type CdaInfo } from '../../member/ccda.ts';
import {
  buildDocumentReference,
  checkUploadFile,
  formatFileSize,
  resolveAuthor,
  type DocumentDetails,
  UPLOAD_ACCEPT,
} from '../../member/documents.ts';
import { DocumentDetailsFields } from '../documents/DocumentDetailsFields.tsx';
import { countUse } from '../../settings/usage.ts';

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
  const [details, setDetails] = useState<DocumentDetails>({
    typeCode: '',
    title: '',
    date: '',
    from: '',
  });
  const { typeCode } = details;
  const [providers, setProviders] = useState<ProviderName[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [saveError, setSaveError] = useState<string>();

  // The household's doctors and clinics, offered as you type "who is it from".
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

  async function choose(picked: File | null) {
    setFile(picked);
    if (cda) {
      // The type came from the last file; let the parent choose again.
      setDetails((d) => ({ ...d, typeCode: '' }));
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
      setDetails((d) => ({
        ...d,
        typeCode: info.typeCode,
        title: d.title || (info.title ?? ''),
        date: d.date || (info.date ?? ''),
      }));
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
    const author = resolveAuthor(details.from, providers);
    try {
      await medplum.createResource(
        buildDocumentReference({
          author,
          patient: patientRef,
          attachment,
          size: file.size,
          typeCode,
          title: details.title,
          date: details.date,
          ...(cda ? { cdaFormat: cda.format } : {}),
          now: new Date().toISOString(),
        }),
      );
    } catch {
      setProgress(undefined);
      setSaveError("The file was uploaded, but we couldn't file it. Please try again.");
      return;
    }
    countUse('add.document');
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
        <Input.Wrapper label="File" withAsterisk>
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
        </Input.Wrapper>
        {cda && (
          <Alert color="blue" variant="light">
            {cda.isCcd
              ? 'This is a Continuity of Care Document (a health summary from a portal). We filled in what we could.'
              : 'This is a health document from a portal. We filled in what we could.'}
          </Alert>
        )}
        <DocumentDetailsFields
          value={details}
          onChange={setDetails}
          providerNames={providers.map((p) => p.label)}
          fileName={file?.name}
          showErrors={showErrors}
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
