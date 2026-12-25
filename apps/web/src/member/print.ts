import { frameNote } from './html-note.ts';

export interface PrintDetail {
  label: string;
  value: string;
}

/** `all: initial` keeps the note's own styles away from the heading Boshi adds. */
const HEADING = 'all:initial;display:block;font:14px/1.5 system-ui,sans-serif;color:#000;';

/**
 * A document as a page to print: what it is, whose, when and who it is from, above the document
 * itself. Unlike the frame in the viewer, this page isn't sandboxed (phones don't print a frame
 * reliably), so whatever could run is taken out, on top of the policy that stops it running.
 */
export function printPage(title: string, details: PrintDetail[], html: string): string {
  const page = new DOMParser().parseFromString(frameNote(html).html, 'text/html');
  page.querySelectorAll('script, iframe, frame, object, embed').forEach((el) => {
    el.remove();
  });
  page.querySelectorAll('*').forEach((el) => {
    for (const { name } of Array.from(el.attributes)) {
      if (name.startsWith('on')) {
        el.removeAttribute(name);
      }
    }
  });

  const block = (style: string, ...children: (Node | string)[]) => {
    const el = page.createElement('div');
    el.setAttribute('style', HEADING + style);
    el.append(...children);
    return el;
  };
  page.title = title;
  page.body.prepend(
    block(
      'border-bottom:1px solid #000;padding-bottom:12px;margin-bottom:16px',
      block('font-size:20px;font-weight:700', title),
      ...details.map(({ label, value }) => block('', `${label}: ${value}`)),
    ),
  );
  const doctype = page.compatMode === 'CSS1Compat' ? '<!DOCTYPE html>' : '';
  return doctype + page.documentElement.outerHTML;
}

/**
 * Opens a page in its own tab and brings up the print screen, where it can also be saved as a PDF.
 * Call it straight from a click. Returns false if the browser didn't allow the tab.
 */
export function openToPrint(html: string): boolean {
  const tab = window.open('', '_blank');
  if (!tab) {
    return false;
  }
  tab.opener = null;
  // The tab starts empty and under Boshi's own policy; there is no other way to fill it that
  // every phone's browser prints.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  tab.document.write(html);
  tab.document.close();
  const print = () => {
    tab.focus();
    tab.print();
  };
  // Once its pictures are ready.
  if (tab.document.readyState === 'complete') {
    print();
  } else {
    tab.addEventListener('load', print, { once: true });
  }
  return true;
}
