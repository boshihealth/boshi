import { sourceUri } from '@boshi/fhir-model';
import { describe, expect, it } from 'vitest';
import {
  buildDocumentReference,
  checkUploadFile,
  fileKind,
  formatFileSize,
  isCurrentDocument,
} from './documents.ts';

const NOW = '2026-12-23T10:00:00.000Z';
const base = {
  patient: { reference: 'Patient/jane' },
  attachment: { url: 'Binary/abc', contentType: 'application/pdf', title: 'scan.pdf' },
  size: 2048,
  typeCode: '11502-2',
  title: '',
  date: '',
  now: NOW,
};

describe('buildDocumentReference', () => {
  it('files an upload as a US Core DocumentReference marked as manual', () => {
    expect(
      buildDocumentReference({ ...base, title: ' Allergy test ', date: '2026-11-20' }),
    ).toEqual({
      resourceType: 'DocumentReference',
      meta: { source: sourceUri('manual') },
      status: 'current',
      type: {
        coding: [{ system: 'http://loinc.org', code: '11502-2', display: 'Laboratory report' }],
        text: 'Lab report',
      },
      category: [
        {
          coding: [
            {
              system: 'http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category',
              code: 'clinical-note',
              display: 'Clinical Note',
            },
          ],
        },
      ],
      subject: { reference: 'Patient/jane' },
      date: NOW,
      description: 'Allergy test',
      content: [
        {
          attachment: {
            url: 'Binary/abc',
            contentType: 'application/pdf',
            title: 'scan.pdf',
            size: 2048,
          },
        },
      ],
      context: { period: { start: '2026-11-20' } },
    });
  });

  it('uses the file name when no title is typed, and leaves out an empty date', () => {
    const doc = buildDocumentReference(base);
    expect(doc.description).toBe('scan.pdf');
    expect(doc.context).toBeUndefined();
  });

  it('marks a CCD with its C-CDA format', () => {
    const doc = buildDocumentReference({ ...base, typeCode: '34133-9', cdaFormat: 'r21' });
    expect(doc.type?.text).toBe('Continuity of Care Document');
    expect(doc.content[0]?.format?.code).toBe('urn:hl7-org:sdwg:ccda-structuredBody:2.1');
  });

  it('refuses a type that is not on the list', () => {
    expect(() => buildDocumentReference({ ...base, typeCode: '00000-0' })).toThrow();
  });
});

describe('files', () => {
  it('knows which viewer a file needs', () => {
    expect(fileKind('application/pdf')).toBe('pdf');
    expect(fileKind('', 'Scan.PDF')).toBe('pdf');
    expect(fileKind('image/jpeg')).toBe('image');
    expect(fileKind('application/cda+xml')).toBe('xml');
    expect(fileKind('application/zip', 'a.zip')).toBe('other');
  });

  it('only accepts PDFs, images and XML', () => {
    expect(checkUploadFile({ name: 'a.pdf', type: 'application/pdf', size: 10 })).toBeUndefined();
    expect(checkUploadFile({ name: 'a.docx', type: 'application/msword', size: 10 })).toMatch(
      /PDFs, photos/,
    );
    expect(checkUploadFile({ name: 'a.png', type: 'image/png', size: 0 })).toBe(
      'This file is empty.',
    );
  });

  it('formats sizes', () => {
    expect(formatFileSize(500)).toBe('500 bytes');
    expect(formatFileSize(2048)).toBe('2 KB');
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });

  it('shows only current documents by default', () => {
    const doc = (status: 'current' | 'superseded') => ({
      resourceType: 'DocumentReference' as const,
      status,
      content: [],
    });
    expect(isCurrentDocument(doc('current'))).toBe(true);
    expect(isCurrentDocument(doc('superseded'))).toBe(false);
  });
});
