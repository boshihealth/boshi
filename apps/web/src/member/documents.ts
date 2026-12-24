import {
  CdaFormats,
  CLINICAL_NOTE_CATEGORY,
  CodeSystems,
  DocumentTypes,
  sourceUri,
} from '@boshi/fhir-model';
import type { Attachment, DocumentReference, Patient, Reference } from '@medplum/fhirtypes';
import type { CdaFormat } from './ccda.ts';

/** Files a parent can upload: PDFs, photos and screenshots, and CCDs (XML). */
export const UPLOAD_ACCEPT = 'application/pdf,image/*,.xml,text/xml,application/xml';

/** The kind of viewer a file needs. */
export type FileKind = 'pdf' | 'image' | 'xml' | 'other';

export function fileKind(contentType: string | undefined, name = ''): FileKind {
  const type = contentType ?? '';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
    return 'pdf';
  }
  if (type.startsWith('image/')) {
    return 'image';
  }
  if (type.includes('xml') || /\.xml$/i.test(name)) {
    return 'xml';
  }
  return 'other';
}

/** Returns a plain error for a file Boshi will not keep, or undefined if it is fine. */
export function checkUploadFile(file: { name: string; type: string; size: number }) {
  if (fileKind(file.type, file.name) === 'other') {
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
    ...(input.date ? { context: { period: { start: input.date } } } : {}),
  };
}

/** Documents to show by default: not replaced by a newer one (ADR-017), not entered in error. */
export const isCurrentDocument = (doc: DocumentReference) => doc.status === 'current';
