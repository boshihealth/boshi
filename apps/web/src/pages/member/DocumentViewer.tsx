import {
  Alert,
  Anchor,
  Button,
  Center,
  Divider,
  Group,
  Image,
  Loader,
  Stack,
  Text,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { DiagnosticReport, DocumentReference } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { notifications } from '@mantine/notifications';
import { IconPencil, IconPrinter, IconTrash } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { EarlierVersions } from '../../components/EarlierVersions.tsx';
import { Modal } from '../../components/Popup.tsx';
import { reportDocument } from '../../logs/lab-reports.ts';
import { parseCda, type CdaDocument } from '../../member/ccda.ts';
import {
  bestAttachment,
  canChangeDocument,
  documentFrom,
  downloadName,
  fileKind,
  type FileKind,
  hasFile,
} from '../../member/documents.ts';
import { frameNote, type FramedNote } from '../../member/html-note.ts';
import { openToPrint, printPage } from '../../member/print.ts';
import { documentItem, documentTypeLabel, formatRecordDate } from '../../member/records.ts';
import {
  changesOf,
  documentView,
  isWholeHistory,
  snapshotsOf,
  VERSION_LIMIT,
  type VersionChange,
} from '../../member/versions.ts';
import { base64ToBlob, downloadFile, ownFileUrl } from '../../transfer/files.ts';
import { CcdView } from './CcdView.tsx';
import { HtmlNote } from './HtmlNote.tsx';
import { PdfPages } from './PdfPages.tsx';

type ViewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ready';
      kind: FileKind;
      blob: Blob;
      url: string;
      fileName: string;
      ccd?: CdaDocument | undefined;
      note?: FramedNote | undefined;
      text?: string | undefined;
    };

/**
 * Shows one document. The file is fetched through the signed-in Medplum client (which handles
 * Binary URLs and the signed storage links Medplum hands out) and shown from a local blob URL:
 * photos and PDF pages inline, CCDs as readable sections. Mount with a `key` per document.
 * A document the family added can have its details edited or be removed from here.
 */
export function DocumentViewer({
  doc: current,
  report = false,
  memberName,
  onClose,
  onEdit,
  onRemove,
}: {
  doc: DocumentReference;
  /** `doc` was made from a test report (see lab-reports.ts), which is the record to read. */
  report?: boolean;
  /** Whose document it is, for the top of a printed copy. */
  memberName: string;
  onClose: () => void;
  onEdit?: (() => void) | undefined;
  onRemove?: (() => void) | undefined;
}) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  /** The earlier version on screen, if not the current one. */
  const [earlier, setEarlier] = useState<VersionChange<DocumentReference>>();
  const doc = earlier?.before ?? current;
  const item = documentItem(doc);
  const changeable = canChangeDocument(doc);
  /** The words of a health summary or text note, as shown. */
  const readable = useRef<HTMLDivElement>(null);

  function print(note: FramedNote | undefined) {
    const details = [
      { label: 'Patient', value: memberName },
      { label: 'Type', value: documentTypeLabel(doc.type) },
      { label: 'Date', value: formatRecordDate(item.date) },
      { label: 'From', value: documentFrom(doc).join(', ') },
      { label: 'Source', value: item.source?.replace(/^From /, '') },
    ].flatMap(({ label, value }) => (value ? [{ label, value }] : []));
    const html = note?.html ?? `<!DOCTYPE html>${readable.current?.innerHTML ?? ''}`;
    if (!openToPrint(printPage(item.title, details, html))) {
      notifications.show({
        color: 'red',
        message: 'Your browser blocked the page to print. Allow pop-ups for Boshi and try again.',
      });
    }
  }

  useEffect(() => {
    // An object, not a plain flag, so the checks after each await read its current value.
    const run = { cancelled: false };
    let objectUrl: string | undefined;
    (async () => {
      // Read it again first: the file link Medplum gives out is signed and expires.
      const opts = { cache: 'no-cache' as const };
      let fresh = doc;
      if (doc.id && !earlier) {
        fresh = report
          ? reportDocument(await medplum.readResource('DiagnosticReport', doc.id, opts))
          : await medplum.readResource('DocumentReference', doc.id, opts);
      }
      if (!hasFile(fresh)) {
        if (!run.cancelled) {
          setState({
            status: 'error',
            message: canChangeDocument(fresh)
              ? 'There is no file with this document, only the details above.'
              : 'The patient portal listed this document but did not include its file. You may be able to read it on the portal itself.',
          });
        }
        return;
      }
      const attachment = bestAttachment(fresh);
      let blob: Blob;
      if (attachment?.data) {
        // A short text kept inside the record, e.g. in an imported file.
        blob = base64ToBlob(attachment.data, attachment.contentType ?? 'text/plain');
      } else if (!attachment?.url) {
        throw new Error('no file');
      } else if (!ownFileUrl(medplum, attachment.url)) {
        // Fetching sends the login along, so never fetch a link to someone else's server.
        if (!run.cancelled) {
          setState({
            status: 'error',
            message: "This file is kept on another website and wasn't part of the import.",
          });
        }
        return;
      } else {
        blob = await downloadFile(medplum, attachment.url);
      }
      // A web page instead of the file means the link went somewhere other than Medplum's
      // file storage (for example a wrong server address); never show that page as the file.
      const kind = fileKind(attachment.contentType ?? blob.type, attachment.title);
      if (blob.type.startsWith('text/html') && kind !== 'html') {
        throw new Error('not the file');
      }
      const ccd = kind === 'xml' ? parseCda(await blob.text()) : undefined;
      const note = kind === 'html' ? frameNote(await blob.text()) : undefined;
      const text = kind === 'text' ? await blob.text() : undefined;
      if (run.cancelled) {
        return;
      }
      // A web page someone else wrote must never open as a page of Boshi's: only as a download.
      objectUrl = URL.createObjectURL(
        kind === 'html' ? new Blob([blob], { type: 'application/octet-stream' }) : blob,
      );
      const fileName = downloadName(fresh, kind);
      setState({ status: 'ready', kind, blob, url: objectUrl, fileName, ccd, note, text });
    })().catch(() => {
      if (!run.cancelled) {
        setState({
          status: 'error',
          message: 'We could not open this file. Check your connection and try again.',
        });
      }
    });
    return () => {
      run.cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [medplum, doc, earlier, report]);

  function show(version: VersionChange<DocumentReference> | undefined) {
    setState({ status: 'loading' });
    setEarlier(version);
  }

  async function loadChanges() {
    const id = current.id ?? '';
    const newest = { count: VERSION_LIMIT };
    const opts = { cache: 'no-cache' as const };
    const history = report
      ? await medplum.readHistory('DiagnosticReport', id, newest, opts)
      : await medplum.readHistory('DocumentReference', id, newest, opts);
    const versions = snapshotsOf<DiagnosticReport | DocumentReference>(history).map((s) => ({
      at: s.at,
      value: s.value.resourceType === 'DiagnosticReport' ? reportDocument(s.value) : s.value,
    }));
    return changesOf(versions, documentView, isWholeHistory(history));
  }

  const facts = [
    item.detail,
    formatRecordDate(item.date),
    ...documentFrom(doc),
    item.source,
  ].filter(Boolean);

  return (
    <Modal opened onClose={onClose} title={item.title} fullScreen={phone} size="xl">
      <Stack>
        {earlier && (
          <Alert color="yellow" title="This is an earlier version">
            <Stack gap="xs" align="flex-start">
              <Text size="sm">It was replaced {formatRecordDate(earlier.at)}.</Text>
              <Button
                variant="default"
                size="compact-sm"
                onClick={() => {
                  show(undefined);
                }}
              >
                Back to the current version
              </Button>
            </Stack>
          </Alert>
        )}
        {facts.length > 0 && (
          <Text size="sm" c="dimmed">
            {facts.join(' · ')}
          </Text>
        )}
        {state.status === 'loading' && (
          <Center py="xl">
            <Loader />
          </Center>
        )}
        {state.status === 'error' && <Alert color="red">{state.message}</Alert>}
        {state.status === 'ready' && (
          <>
            {state.kind === 'image' && (
              <Image src={state.url} alt={item.title} fit="contain" radius="sm" />
            )}
            {state.kind === 'pdf' && <PdfPages data={state.blob} title={item.title} />}
            {state.kind === 'xml' &&
              (state.ccd ? (
                <div ref={readable}>
                  <CcdView doc={state.ccd} />
                </div>
              ) : (
                <Text size="sm">
                  This file is not a health summary we can show here. You can download it.
                </Text>
              ))}
            {state.note && <HtmlNote note={state.note} title={item.title} />}
            {state.kind === 'text' && (
              <div ref={readable}>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {state.text}
                </Text>
              </div>
            )}
            {state.kind === 'other' && (
              <Text size="sm">We can't show this kind of file here. You can download it.</Text>
            )}
            <Group gap="md">
              {(state.note ?? state.ccd ?? state.text) !== undefined && (
                <Button
                  variant="default"
                  leftSection={<IconPrinter size={16} />}
                  onClick={() => {
                    print(state.note);
                  }}
                >
                  Print or save as PDF
                </Button>
              )}
              <Anchor href={state.url} download={state.fileName} size="sm">
                Download a copy
              </Anchor>
            </Group>
          </>
        )}
        {current.id && !earlier && (
          <EarlierVersions load={loadChanges} canOpen={hasFile} onOpen={show} />
        )}
        {!earlier && (onEdit ?? onRemove) && (
          <>
            <Divider />
            {changeable ? (
              <Group gap="sm">
                {onEdit && (
                  <Button variant="default" leftSection={<IconPencil size={16} />} onClick={onEdit}>
                    Edit details
                  </Button>
                )}
                {onRemove && (
                  <Button
                    variant="subtle"
                    color="red"
                    leftSection={<IconTrash size={16} />}
                    onClick={onRemove}
                  >
                    Remove
                  </Button>
                )}
              </Group>
            ) : (
              <Text size="xs" c="dimmed">
                This document came from a patient portal, so it can only be changed there.
              </Text>
            )}
          </>
        )}
      </Stack>
    </Modal>
  );
}
