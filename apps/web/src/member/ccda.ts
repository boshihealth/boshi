import { CCD_DOCUMENT_TYPE_CODE, CdaFormats, CdaTemplates, DocumentTypes } from '@boshi/fhir-model';

/**
 * Reading C-CDA documents (CCDs and their siblings) in the browser, with DOMParser.
 *
 * Nothing from the file is ever injected as HTML: the narrative is copied into a small tree of
 * allowed tags with no attributes (except table cell spans), which React then renders as text.
 */

const V3 = 'urn:hl7-org:v3';
const LOINC_OID = '2.16.840.1.113883.6.1';

export type CdaFormat = keyof typeof CdaFormats;

/** What an uploaded XML file turned out to be. */
export interface CdaInfo {
  /** A Continuity of Care Document (code 34133-9 or the CCD template). */
  isCcd: boolean;
  /** The best document type to file it under (a code from DocumentTypes). */
  typeCode: string;
  /** C-CDA 2.1 when its templates carry a version, else 1.1. */
  format: CdaFormat;
  title?: string;
  /** YYYY-MM-DD, from effectiveTime. */
  date?: string;
}

function parseXml(xml: string): Element | undefined {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    return undefined;
  }
  const root = doc.documentElement;
  return root.localName === 'ClinicalDocument' && root.namespaceURI === V3 ? root : undefined;
}

/** Direct children in the CDA namespace with this name. */
function children(el: Element | undefined, name: string): Element[] {
  if (!el) {
    return [];
  }
  return Array.from(el.children).filter((c) => c.localName === name && c.namespaceURI === V3);
}

const child = (el: Element | undefined, name: string) => children(el, name)[0];

/** Follows a path of child names, e.g. path(root, 'component', 'structuredBody'). */
function path(el: Element | undefined, ...names: string[]): Element | undefined {
  return names.reduce<Element | undefined>((cur, name) => child(cur, name), el);
}

const text = (el: Element | undefined) => el?.textContent.replace(/\s+/g, ' ').trim() ?? undefined;

/** An HL7 timestamp (20250314120000-0500) as YYYY-MM-DD, if it has a full date. */
export function hl7Date(value: string | null | undefined): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(value ?? '');
  return match ? `${match[1] ?? ''}-${match[2] ?? ''}-${match[3] ?? ''}` : undefined;
}

/** Whether a file's name or type says it is XML. */
export const isXmlFile = (file: { name: string; type: string }) =>
  file.type.includes('xml') || /\.(xml|cda|ccd|ccda)$/i.test(file.name);

/** Recognises a C-CDA document. Returns undefined for anything else (or broken XML). */
export function detectCda(xml: string): CdaInfo | undefined {
  const root = parseXml(xml);
  if (!root) {
    return undefined;
  }
  const templates = children(root, 'templateId');
  const code = child(root, 'code');
  const loinc = code?.getAttribute('codeSystem') === LOINC_OID ? code.getAttribute('code') : null;
  const isCcd =
    loinc === CCD_DOCUMENT_TYPE_CODE ||
    templates.some((t) => t.getAttribute('root') === CdaTemplates.ccd);
  const known = DocumentTypes.find((t) => t.code === loinc)?.code;
  const typeCode = isCcd ? CCD_DOCUMENT_TYPE_CODE : (known ?? '34109-9');
  const format: CdaFormat = templates.some((t) => t.getAttribute('extension')) ? 'r21' : 'r11';
  const info: CdaInfo = { isCcd, typeCode, format };
  const title = text(child(root, 'title'));
  if (title) {
    info.title = title;
  }
  const date = hl7Date(child(root, 'effectiveTime')?.getAttribute('value'));
  if (date) {
    info.date = date;
  }
  return info;
}

/** The HTML tags a narrative may become. Nothing else is ever rendered. */
export type NarrativeTag =
  | 'p'
  | 'div'
  | 'h4'
  | 'pre'
  | 'ul'
  | 'ol'
  | 'li'
  | 'table'
  | 'caption'
  | 'thead'
  | 'tbody'
  | 'tfoot'
  | 'tr'
  | 'th'
  | 'td'
  | 'br'
  | 'span'
  | 'strong'
  | 'em'
  | 'sub'
  | 'sup';

export type NarrativeNode =
  string | { tag: NarrativeTag; children: NarrativeNode[]; colSpan?: number; rowSpan?: number };

const DIRECT: Partial<Record<string, NarrativeTag>> = {
  paragraph: 'p',
  item: 'li',
  table: 'table',
  caption: 'caption',
  thead: 'thead',
  tbody: 'tbody',
  tfoot: 'tfoot',
  tr: 'tr',
  th: 'th',
  td: 'td',
  br: 'br',
  sub: 'sub',
  sup: 'sup',
  linkHtml: 'span',
  footnote: 'span',
  footnoteRef: 'span',
};

/** Elements whose content is never shown. */
const DROP = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'renderMultiMedia',
  'col',
  'colgroup',
]);

/** Parents where whitespace between elements is layout, not text (React rejects it there). */
const NO_TEXT = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'ul', 'ol']);

function tagFor(el: Element): NarrativeTag | undefined {
  const name = el.localName;
  if (name === 'list') {
    return el.getAttribute('listType') === 'ordered' ? 'ol' : 'ul';
  }
  if (name === 'content') {
    const style = el.getAttribute('styleCode') ?? '';
    return /bold/i.test(style) ? 'strong' : /italics/i.test(style) ? 'em' : 'span';
  }
  return DIRECT[name];
}

const span = (value: string | null) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 && n < 1000 ? n : undefined;
};

function convertChildren(el: Element, parentTag: NarrativeTag | undefined): NarrativeNode[] {
  const result: NarrativeNode[] = [];
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === node.TEXT_NODE || node.nodeType === node.CDATA_SECTION_NODE) {
      const value = (node.nodeValue ?? '').replace(/\s+/g, ' ');
      if (value.trim() || (value && !(parentTag && NO_TEXT.has(parentTag)))) {
        result.push(value);
      }
    } else if (node.nodeType === node.ELEMENT_NODE) {
      result.push(...convertElement(node as Element));
    }
  }
  return result;
}

function wrapRows(nodes: NarrativeNode[]): NarrativeNode[] {
  const rows = nodes.filter((n) => typeof n !== 'string' && n.tag === 'tr');
  const rest = nodes.filter((n) => typeof n !== 'string' && n.tag !== 'tr');
  return [...rest, { tag: 'tbody', children: rows }];
}

function convertElement(el: Element): NarrativeNode[] {
  if (DROP.has(el.localName)) {
    return [];
  }
  const tag = tagFor(el);
  const kids = convertChildren(el, tag);
  if (!tag) {
    // Unknown element: keep its text, lose the element.
    return kids;
  }
  // A table with rows straight under it gets a tbody, as HTML requires.
  const body =
    tag === 'table' && kids.some((k) => typeof k !== 'string' && k.tag === 'tr')
      ? wrapRows(kids)
      : kids;
  const node: NarrativeNode = { tag, children: tag === 'br' ? [] : body };
  const colSpan = span(el.getAttribute('colspan'));
  const rowSpan = span(el.getAttribute('rowspan'));
  if ((tag === 'td' || tag === 'th') && colSpan) {
    node.colSpan = colSpan;
  }
  if ((tag === 'td' || tag === 'th') && rowSpan) {
    node.rowSpan = rowSpan;
  }
  return [node];
}

export interface CdaSection {
  title: string;
  narrative: NarrativeNode[];
  sections: CdaSection[];
}

export interface CdaDocument {
  title: string;
  date?: string;
  patient?: string;
  author?: string;
  sections: CdaSection[];
}

function convertSection(section: Element): CdaSection {
  const narrativeEl = child(section, 'text');
  return {
    title: text(child(section, 'title')) ?? text(child(section, 'code')) ?? 'Section',
    narrative: narrativeEl ? convertChildren(narrativeEl, undefined) : [],
    sections: children(section, 'component').flatMap((c) =>
      children(c, 'section').map(convertSection),
    ),
  };
}

function personName(name: Element | undefined): string | undefined {
  if (!name) {
    return undefined;
  }
  const parts = [...children(name, 'given'), ...children(name, 'family')].map(text);
  const joined = parts.filter(Boolean).join(' ');
  return joined || text(name);
}

/** Reads a C-CDA document for display, or returns undefined if it is not one. */
export function parseCda(xml: string): CdaDocument | undefined {
  const root = parseXml(xml);
  if (!root) {
    return undefined;
  }
  const doc: CdaDocument = {
    title: text(child(root, 'title')) ?? 'Health summary',
    sections: children(path(root, 'component', 'structuredBody'), 'component').flatMap((c) =>
      children(c, 'section').map(convertSection),
    ),
  };
  const date = hl7Date(child(root, 'effectiveTime')?.getAttribute('value'));
  if (date) {
    doc.date = date;
  }
  const patient = personName(path(root, 'recordTarget', 'patientRole', 'patient', 'name'));
  if (patient) {
    doc.patient = patient;
  }
  const assigned = path(root, 'author', 'assignedAuthor');
  const author =
    text(path(assigned, 'representedOrganization', 'name')) ??
    personName(path(assigned, 'assignedPerson', 'name'));
  if (author) {
    doc.author = author;
  }
  return doc;
}
