import {
  CdaFormats,
  CLINICAL_NOTE_CATEGORY,
  CodeSystems,
  DocumentTypes,
  parseSourceUri,
  sourceUri,
} from '@boshi/fhir-model';
import { isVisitNote } from '@boshi/forms';
import type { Attachment, DocumentReference, Patient, Reference } from '@medplum/fhirtypes';
import type { CdaFormat } from './ccda.ts';
import { documentItem, documentTypeLabel, formatRecordDate, type RecordItem } from './records.ts';

/** Files a parent can upload: PDFs, photos and screenshots, and CCDs (XML). */
export const UPLOAD_ACCEPT = 'application/pdf,image/*,.xml,text/xml,application/xml';

/** The kind of viewer a file needs. */
export type FileKind = 'pdf' | 'image' | 'xml' | 'html' | 'text' | 'other';

/** What a parent can upload; portals and imported files can also have web pages and plain text. */
const UPLOAD_KINDS: readonly FileKind[] = ['pdf', 'image', 'xml'];

export function fileKind(contentType: string | undefined, name = ''): FileKind {
  const type = contentType ?? '';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
    return 'pdf';
  }
  if (type.startsWith('image/')) {
    return 'image';
  }
  if (/^(text\/html|application\/xhtml\+xml)\b/.test(type)) {
    return 'html';
  }
  if (type.includes('xml') || /\.xml$/i.test(name)) {
    return 'xml';
  }
  return type.startsWith('text/plain') ? 'text' : 'other';
}

/**
 * The copy of a document to open: portals can send one note in several formats, e.g. a web page
 * and RTF, so the first that is here and can be shown is best.
 */
export function bestAttachment(doc: DocumentReference): Attachment | undefined {
  const all = doc.content.map((c) => c.attachment);
  const here = all.filter((a) => a.url ?? a.data);
  return here.find((a) => fileKind(a.contentType, a.title) !== 'other') ?? here[0] ?? all[0];
}

/** Whether a document came with a file: a portal can list one without sending what is in it. */
export const hasFile = (doc: DocumentReference) =>
  doc.content.some((c) => c.attachment.url ?? c.attachment.data);

/** What a downloaded file's name ends with when the file came without a name. */
const EXTENSIONS: Partial<Record<FileKind, string>> = {
  pdf: '.pdf',
  xml: '.xml',
  html: '.html',
  text: '.txt',
};

/**
 * The name a downloaded copy gets. A file the family added keeps its own; one from a portal says
 * what it is, when and who it is from, e.g. "Visit note - May 21, 2023 - Dr. Lin.html", as the
 * file itself, which is never changed, often says none of this.
 */
export function downloadName(doc: DocumentReference, kind: FileKind): string {
  const own = bestAttachment(doc)?.title?.trim();
  if (own && canChangeDocument(doc)) {
    return own;
  }
  const { title, date } = documentItem(doc);
  const extension = /\.[a-z0-9]{1,5}$/i;
  const name = [title.replace(extension, ''), formatRecordDate(date), ...documentFrom(doc)]
    .filter(Boolean)
    .join(' - ')
    // Characters some devices don't allow in a file name.
    .replace(/[\\/:*?"<>|\s\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, 150);
  return `${name}${EXTENSIONS[kind] ?? extension.exec(own ?? '')?.[0] ?? ''}`;
}

/** Returns a plain error for a file Boshi will not keep, or undefined if it is fine. */
export function checkUploadFile(file: { name: string; type: string; size: number }) {
  if (!UPLOAD_KINDS.includes(fileKind(file.type, file.name))) {
    return 'Boshi can keep PDFs, photos, screenshots and CCD files (.xml). Try one of those.';
  }
  if (file.size === 0) {
    return 'This file is empty.';
  }
  return undefined;
}

/** "2.4 MB" */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} bytes`;
  }
  if (bytes < 1024 * 1024) {
    return `${String(Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Who a document is from, as `DocumentReference.author` takes it. */
export type DocumentAuthor = NonNullable<DocumentReference['author']>[number];

export interface DocumentInput {
  patient: Reference<Patient>;
  /** The stored file, as `createAttachment` returned it (url, contentType, title). */
  attachment: Attachment;
  size: number;
  /** LOINC code from DocumentTypes. */
  typeCode: string;
  /** Optional title typed by the parent; falls back to the file name. */
  title: string;
  /** YYYY-MM-DD the document is about (visit or report date), or empty. */
  date: string;
  /** Set for a C-CDA file. */
  cdaFormat?: CdaFormat;
  /** The doctor or clinic it came from: a household provider, or just a typed name. */
  author?: DocumentAuthor | undefined;
  /** When it is filed (an instant). */
  now: string;
}

/**
 * The US Core DocumentReference for an uploaded file (Key Logic 7, ADR-018). The file itself is
 * the Binary the attachment points to and is never changed. `date` is when it was filed (FHIR wants
 * an instant there); the date the document is about goes in `context.period.start`.
 */
export function buildDocumentReference(input: DocumentInput): DocumentReference {
  const type = DocumentTypes.find((t) => t.code === input.typeCode);
  if (!type) {
    throw new Error(`Unknown document type: ${input.typeCode}`);
  }
  // The attachment keeps the file's own name (used when it is downloaded); the parent's title,
  // or the file name if none was typed, is the description shown in the list.
  const title = (input.title.trim() || input.attachment.title) ?? type.label;
  return {
    resourceType: 'DocumentReference',
    meta: { source: sourceUri('manual') },
    status: 'current',
    type: {
      coding: [{ system: CodeSystems.loinc, code: type.code, display: type.loincName }],
      text: type.label,
    },
    category: [{ coding: [CLINICAL_NOTE_CATEGORY] }],
    subject: input.patient,
    date: input.now,
    description: title,
    content: [
      {
        attachment: {
          ...input.attachment,
          size: input.size,
        },
        ...(input.cdaFormat ? { format: CdaFormats[input.cdaFormat] } : {}),
      },
    ],
    ...(input.author?.reference || input.author?.display?.trim() ? { author: [input.author] } : {}),
    ...(input.date ? { context: { period: { start: input.date } } } : {}),
  };
}

/** Documents to show by default: not replaced by a newer one (ADR-017), not entered in error. */
export const isCurrentDocument = (doc: DocumentReference) => doc.status === 'current';

/**
 * Documents a parent ever sees: everything except records entered in error, and a visit's typed
 * notes (shown, changed and removed with the visit on the Summary, as they may be private).
 */
export const isListedDocument = (doc: DocumentReference) =>
  doc.status !== 'entered-in-error' && !isVisitNote(doc);

/** Who a document is from: its authors, then the organisation that keeps it. */
export function documentFrom(doc: DocumentReference): string[] {
  const names = [...(doc.author ?? []), ...(doc.custodian ? [doc.custodian] : [])]
    .map((ref) => ref.display?.trim())
    .filter((name): name is string => Boolean(name));
  return [...new Set(names)];
}

/** One entry on the Documents timeline. */
export interface TimelineEntry extends RecordItem {
  /** Plain type label, e.g. "Lab report"; "Document" if it has no type we know. */
  typeLabel: string;
  /** LOINC code of the type, if any, to colour the badge. */
  typeCode?: string;
  /** Replaced by a newer version (ADR-017). */
  replaced: boolean;
}

export function timelineEntry(doc: DocumentReference): TimelineEntry {
  const item = documentItem(doc);
  const typeLabel = documentTypeLabel(doc.type) ?? 'Document';
  const detail = [
    ...documentFrom(doc),
    hasFile(doc) ? undefined : 'No file included',
    doc.status === 'superseded' ? 'Replaced by a newer version' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const entry: TimelineEntry = { ...item, typeLabel, replaced: doc.status === 'superseded' };
  delete entry.detail;
  if (detail) {
    entry.detail = detail;
  }
  const typeCode = doc.type?.coding?.find((c) => c.system === CodeSystems.loinc)?.code;
  if (typeCode) {
    entry.typeCode = typeCode;
  }
  return entry;
}

/** Everything a search on the Documents tab looks at: title, type, doctor or clinic, description, file name. */
export function documentSearchText(doc: DocumentReference): string {
  return [
    doc.description,
    documentTypeLabel(doc.type),
    doc.type?.text,
    ...documentFrom(doc),
    ...doc.content.map((c) => c.attachment.title),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/** True if every word typed appears somewhere in the document's text. */
export function matchesSearch(doc: DocumentReference, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return true;
  }
  const text = documentSearchText(doc);
  return words.every((word) => text.includes(word));
}

export interface DocumentFilter {
  query: string;
  /** Type labels from `documentTypesPresent`. None, or left out, for all. */
  types?: string[];
  /** Include replaced versions. */
  showOlder: boolean;
}

/** The documents to show for a search and filter, newest first. */
export function filterDocuments(
  docs: DocumentReference[],
  filter: DocumentFilter,
): TimelineEntry[] {
  const types = filter.types ?? [];
  return sortByDateNewestFirst(
    docs
      .filter(isListedDocument)
      .filter((d) => filter.showOlder || isCurrentDocument(d))
      .filter((d) => types.length === 0 || types.includes(documentTypeLabel(d.type) ?? 'Document'))
      .filter((d) => matchesSearch(d, filter.query))
      .map(timelineEntry),
  );
}

function sortByDateNewestFirst<T extends RecordItem>(items: T[]): T[] {
  const key = (item: T) => (item.date ? Date.parse(item.date) || 0 : -Infinity);
  return [...items].sort((a, b) => key(b) - key(a));
}

/** The type labels the type filter offers: only types this member has, in the upload list's order. */
export function documentTypesPresent(docs: DocumentReference[]): string[] {
  const labels = new Set(docs.map((d) => documentTypeLabel(d.type) ?? 'Document'));
  const order = (label: string) => {
    const i = DocumentTypes.findIndex((t) => t.label === label);
    return i === -1 ? DocumentTypes.length : i;
  };
  return [...labels].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
}

// --- Editing and removing ---

/** Plugins whose documents the family added themselves, and so may change or remove. */
const FAMILY_PLUGINS = new Set(['manual', 'file-import']);

/**
 * True if the family added this document (uploaded it here), so they may edit its details or
 * remove it. A document from a patient portal belongs to the portal: changing it here would be
 * undone, or contradicted, by the next sync, so it is read-only.
 */
export function canChangeDocument(doc: DocumentReference): boolean {
  const plugin = doc.meta?.source ? parseSourceUri(doc.meta.source)?.plugin : undefined;
  return plugin !== undefined && FAMILY_PLUGINS.has(plugin);
}

/** The details a parent can change after uploading. The file itself never changes (ADR-018). */
export interface DocumentDetails {
  /** LOINC code from DocumentTypes, or the code already on the document. */
  typeCode: string;
  /** The title shown in the list. Empty means "use the file name". */
  title: string;
  /** YYYY-MM-DD the document is about, or empty. */
  date: string;
  /** The doctor or clinic, as typed. */
  from: string;
}

/** The edit form's values for a document. */
export function documentDetails(doc: DocumentReference): DocumentDetails {
  const fileName = doc.content[0]?.attachment.title;
  const description = doc.description ?? '';
  return {
    typeCode: doc.type?.coding?.find((c) => c.system === CodeSystems.loinc)?.code ?? '',
    // A title that is just the file name was never typed; show it empty, as on upload.
    title: description === fileName ? '' : description,
    date: doc.context?.period?.start?.slice(0, 10) ?? '',
    from: documentFrom(doc)[0] ?? '',
  };
}

/** A doctor or clinic name to match what was typed against. */
export interface KnownAuthor {
  label: string;
  reference: string;
}

/**
 * Who a document is from, for what was typed: one of the household's doctors or clinics if the
 * name matches, the author it already had if the name is unchanged, else just the typed name.
 */
export function resolveAuthor(
  typed: string,
  known: readonly KnownAuthor[],
  current?: DocumentAuthor,
): DocumentAuthor | undefined {
  const name = typed.trim();
  if (!name) {
    return undefined;
  }
  if (current?.display?.trim().toLowerCase() === name.toLowerCase()) {
    return current;
  }
  const match = known.find((p) => p.label.toLowerCase() === name.toLowerCase());
  return match ? { reference: match.reference, display: match.label } : { display: name };
}

/**
 * The same DocumentReference with new details: type, title, date and who it is from. The file
 * (`content`), its id and everything else are kept, so Medplum keeps the old version in history.
 */
export function withDocumentDetails(
  doc: DocumentReference,
  details: DocumentDetails,
  known: readonly KnownAuthor[] = [],
): DocumentReference {
  const knownType = DocumentTypes.find((t) => t.code === details.typeCode);
  const updated: DocumentReference = { ...doc };
  if (knownType) {
    updated.type = {
      coding: [{ system: CodeSystems.loinc, code: knownType.code, display: knownType.loincName }],
      text: knownType.label,
    };
  }
  const fileName = doc.content[0]?.attachment.title;
  const typed = details.title.trim();
  updated.description = typed !== '' ? typed : (fileName ?? knownType?.label ?? 'Document');

  if (details.date) {
    updated.context = {
      ...doc.context,
      period: { ...doc.context?.period, start: details.date },
    };
  } else if (doc.context?.period) {
    const context = { ...doc.context };
    delete context.period;
    if (Object.keys(context).length > 0) {
      updated.context = context;
    } else {
      delete updated.context;
    }
  }

  // Only the first author is shown and edited; any others (e.g. from a CCD) are kept.
  const author = resolveAuthor(details.from, known, doc.author?.[0]);
  const others = (doc.author ?? []).slice(1);
  const authors = [...(author ? [author] : []), ...others];
  if (authors.length > 0) {
    updated.author = authors;
  } else {
    delete updated.author;
  }
  return updated;
}

/**
 * A removed document: marked entered in error, not deleted. It leaves every list, but the record
 * and its file (the Binary) stay in Medplum's history, so a mistake can be undone by an admin.
 */
export function removedDocument(doc: DocumentReference): DocumentReference {
  return { ...doc, status: 'entered-in-error' };
}
