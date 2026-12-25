import type { NarrativeNode, NarrativeTag } from './ccda.ts';

/*
 * Visit notes from a portal are often web pages. They come from outside, so they are never put on
 * the page as they are: this keeps their words and a short list of plain tags, without any
 * attribute, link, picture, style or script.
 */

const TAGS: Partial<Record<string, NarrativeTag>> = {
  p: 'p',
  div: 'div',
  section: 'div',
  article: 'div',
  blockquote: 'div',
  dl: 'div',
  dt: 'div',
  dd: 'div',
  hr: 'br',
  h1: 'h4',
  h2: 'h4',
  h3: 'h4',
  h4: 'h4',
  h5: 'h4',
  h6: 'h4',
  pre: 'pre',
  ul: 'ul',
  ol: 'ol',
  li: 'li',
  table: 'table',
  caption: 'caption',
  thead: 'thead',
  tbody: 'tbody',
  tfoot: 'tfoot',
  tr: 'tr',
  th: 'th',
  td: 'td',
  br: 'br',
  b: 'strong',
  strong: 'strong',
  i: 'em',
  em: 'em',
  sub: 'sub',
  sup: 'sup',
};

/** Left out with everything in them. */
const DROP = new Set([
  'script',
  'style',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'title',
  'noscript',
  'select',
  'button',
  'textarea',
  'colgroup',
]);

/** Parents where whitespace between elements is layout, not text (React rejects it there). */
const NO_TEXT = new Set<NarrativeTag | undefined>([
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'ul',
  'ol',
]);

/** Deeper than any real note; stops a file made to exhaust the browser. */
const MAX_DEPTH = 200;

const span = (value: string | null) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 && n < 1000 ? n : undefined;
};

function convert(parent: Element, tag: NarrativeTag | undefined, depth: number): NarrativeNode[] {
  if (depth > MAX_DEPTH) {
    return [];
  }
  return Array.from(parent.childNodes).flatMap((node): NarrativeNode[] => {
    if (node.nodeType === node.TEXT_NODE) {
      const text = tag === 'pre' ? node.nodeValue : node.nodeValue?.replace(/[ \t\r\n]+/g, ' ');
      return text && (text.trim() || !NO_TEXT.has(tag)) ? [text] : [];
    }
    if (node.nodeType !== node.ELEMENT_NODE) {
      return [];
    }
    const el = node as Element;
    if (DROP.has(el.localName)) {
      return [];
    }
    const own = TAGS[el.localName];
    if (!own) {
      // Unknown element: keep its text, lose the element.
      return convert(el, tag, depth + 1);
    }
    const converted: NarrativeNode = {
      tag: own,
      children: own === 'br' ? [] : convert(el, own, depth + 1),
    };
    if (own === 'td' || own === 'th') {
      const colSpan = span(el.getAttribute('colspan'));
      const rowSpan = span(el.getAttribute('rowspan'));
      if (colSpan) {
        converted.colSpan = colSpan;
      }
      if (rowSpan) {
        converted.rowSpan = rowSpan;
      }
    }
    return [converted];
  });
}

/** A web page's text as safe nodes, or undefined if there is nothing to read in it. */
export function parseHtmlNote(html: string): NarrativeNode[] | undefined {
  // DOMParser runs no scripts and loads nothing.
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const nodes = convert(body, undefined, 0);
  const hasText = (node: NarrativeNode): boolean =>
    typeof node === 'string' ? node.trim() !== '' : node.children.some(hasText);
  return nodes.some(hasText) ? nodes : undefined;
}
