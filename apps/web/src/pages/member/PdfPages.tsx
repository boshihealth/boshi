import { Alert, Center, Loader, Stack, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';

/** Pages drawn at most; a longer PDF says to download it for the rest. */
const MAX_PAGES = 30;

type PdfState =
  { status: 'loading' } | { status: 'ready'; shown: number; total: number } | { status: 'error' };

/**
 * Draws a PDF's pages inside the page, one canvas per page, so it reads the same on every
 * phone and computer. A PDF opened in a new tab from a local blob link is unreliable on phones.
 * PDF.js (Apache 2.0) loads only when a PDF is opened. The legacy build supports older
 * iPhones and Android browsers.
 */
export function PdfPages({ data, title }: { data: Blob; title: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<PdfState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    // A function, so each check after an await reads the current value.
    const stopped = () => cancelled;
    let destroy: (() => Promise<void>) | undefined;
    (async () => {
      const [pdfjs, worker] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      const task = pdfjs.getDocument({ data: new Uint8Array(await data.arrayBuffer()) });
      destroy = () => task.destroy();
      const pdf = await task.promise;
      const box = holder.current;
      if (stopped() || !box) {
        return;
      }
      box.replaceChildren();
      const shown = Math.min(pdf.numPages, MAX_PAGES);
      const width = box.clientWidth || 600;
      const ratio = window.devicePixelRatio || 1;
      for (let n = 1; n <= shown; n++) {
        const page = await pdf.getPage(n);
        if (stopped()) {
          return;
        }
        const viewport = page.getViewport({
          scale: (width / page.getViewport({ scale: 1 }).width) * ratio,
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = '100%';
        canvas.style.height = 'auto';
        canvas.style.display = 'block';
        canvas.style.border = '1px solid var(--mantine-color-default-border)';
        canvas.style.borderRadius = 'var(--mantine-radius-sm)';
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `${title}, page ${String(n)} of ${String(pdf.numPages)}`);
        box.append(canvas);
        await page.render({ canvas, viewport }).promise;
        if (n === 1 && !stopped()) {
          setState({ status: 'ready', shown, total: pdf.numPages });
        }
      }
    })().catch(() => {
      if (!stopped()) {
        setState({ status: 'error' });
      }
    });
    return () => {
      cancelled = true;
      void destroy?.();
    };
  }, [data, title]);

  return (
    <Stack gap="xs">
      {state.status === 'loading' && (
        <Center py="xl">
          <Loader />
        </Center>
      )}
      {state.status === 'error' && (
        <Alert color="red">We could not show this PDF here. You can still download it.</Alert>
      )}
      <Stack ref={holder} gap="sm" data-testid="pdf-pages" />
      {state.status === 'ready' && state.total > state.shown && (
        <Text size="sm" c="dimmed">
          Showing the first {state.shown} of {state.total} pages. Download it to see the rest.
        </Text>
      )}
    </Stack>
  );
}
