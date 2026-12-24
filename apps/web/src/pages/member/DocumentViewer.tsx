import { Alert, Anchor, Button, Center, Image, Loader, Modal, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { DocumentReference } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { parseCda, type CdaDocument } from '../../member/ccda.ts';
import { fileKind, type FileKind } from '../../member/documents.ts';
import { documentItem, formatRecordDate } from '../../member/records.ts';
import { CcdView } from './CcdView.tsx';

type ViewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; kind: FileKind; url: string; ccd?: CdaDocument | undefined };

/**
 * Shows one document. The file is fetched through the signed-in Medplum client (which handles
 * Binary URLs and the signed storage links Medplum hands out) and shown from a local blob URL:
 * photos inline, PDFs in a new tab, CCDs as readable sections. Mount with a `key` per document.
 */
export function DocumentViewer({ doc, onClose }: { doc: DocumentReference; onClose: () => void }) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  const item = documentItem(doc);
  const fileName = doc.content[0]?.attachment.title;

  useEffect(() => {
    // An object, not a plain flag, so the checks after each await read its current value.
    const run = { cancelled: false };
    let objectUrl: string | undefined;
    (async () => {
      // Read it again first: the file link Medplum gives out is signed and expires.
      const fresh = doc.id
        ? await medplum.readResource('DocumentReference', doc.id, { cache: 'no-cache' })
        : doc;
      const attachment = fresh.content[0]?.attachment;
      if (!attachment?.url) {
        throw new Error('no file');
      }
      const blob = await medplum.download(attachment.url);
      const kind = fileKind(attachment.contentType ?? blob.type, attachment.title);
      const ccd = kind === 'xml' ? parseCda(await blob.text()) : undefined;
      if (run.cancelled) {
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      setState({ status: 'ready', kind, url: objectUrl, ccd });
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
  }, [medplum, doc]);

  const facts = [item.detail, formatRecordDate(item.date), item.source].filter(Boolean);

  return (
    <Modal opened onClose={onClose} title={item.title} fullScreen={phone} size="xl">
      <Stack>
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
            {state.kind === 'pdf' && (
              <Stack gap="xs" align="flex-start">
                <Text size="sm">This is a PDF. It opens in a new tab.</Text>
                <Button component="a" href={state.url} target="_blank" rel="noopener noreferrer">
                  Open PDF
                </Button>
              </Stack>
            )}
            {state.kind === 'xml' &&
              (state.ccd ? (
                <CcdView doc={state.ccd} />
              ) : (
                <Text size="sm">
                  This file is not a health summary we can show here. You can download it.
                </Text>
              ))}
            {state.kind === 'other' && (
              <Text size="sm">We can't show this kind of file here. You can download it.</Text>
            )}
            <Anchor href={state.url} download={fileName ?? 'document'} size="sm">
              Download a copy
            </Anchor>
          </>
        )}
      </Stack>
    </Modal>
  );
}
