import { sourceUri } from '@boshi/fhir-model';
import { describe, expect, it } from 'vitest';
import type { DocumentReference } from '@medplum/fhirtypes';
import {
  buildDocumentReference,
  canChangeDocument,
  checkUploadFile,
  documentDetails,
  documentTypesPresent,
  fileKind,
  filterDocuments,
  formatFileSize,
  isCurrentDocument,
  matchesSearch,
  removedDocument,
  resolveAuthor,
  timelineEntry,
  withDocumentDetails,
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

const doc = (
  id: string,
  description: string,
  typeCode: string,
  extra: Partial<DocumentReference> = {},
): DocumentReference => ({
  resourceType: 'DocumentReference',
  id,
  status: 'current',
  description,
  type: { coding: [{ system: 'http://loinc.org', code: typeCode }] },
  date: '2026-01-01T10:00:00Z',
  content: [{ attachment: { url: 'Binary/x', title: `${id}.pdf` } }],
  ...extra,
});

const LAB = '11502-2';
const VISIT = '11506-3';
const labDoc = doc('lab', 'Metabolic panel', LAB, {
  custodian: { display: 'Quest Diagnostics' },
  context: { period: { start: '2026-12-01' } },
});
const visitDoc = doc('visit', 'Asthma action plan', VISIT, {
  author: [{ reference: 'Practitioner/lin', display: 'Dr. Elena Lin' }],
  context: { period: { start: '2026-10-12' } },
});
const docs = [
  labDoc,
  visitDoc,
  doc('old', 'Asthma action plan (2025)', VISIT, { status: 'superseded' }),
  doc('oops', 'Wrong child', LAB, { status: 'entered-in-error' }),
];

describe('buildDocumentReference author', () => {
  it('records who it is from, linked when it is a household provider', () => {
    const author = { reference: 'Practitioner/lin', display: 'Dr. Elena Lin' };
    expect(buildDocumentReference({ ...base, author }).author).toEqual([author]);
    expect(buildDocumentReference({ ...base, author: { display: '  ' } }).author).toBeUndefined();
    expect(buildDocumentReference(base).author).toBeUndefined();
  });
});

describe('Documents timeline', () => {
  it('builds an entry with its type and who it is from', () => {
    expect(timelineEntry(visitDoc)).toMatchObject({
      id: 'visit',
      title: 'Asthma action plan',
      typeLabel: 'Visit note',
      typeCode: VISIT,
      date: '2026-10-12',
      detail: 'Dr. Elena Lin',
      replaced: false,
    });
    expect(timelineEntry(docs[2] ?? visitDoc).detail).toBe('Replaced by a newer version');
  });

  it('lists current documents newest first, older versions only when asked', () => {
    const ids = (showOlder: boolean) =>
      filterDocuments(docs, { query: '', showOlder }).map((e) => e.id);
    expect(ids(false)).toEqual(['lab', 'visit']);
    expect(ids(true)).toEqual(['lab', 'visit', 'old']);
  });

  it('searches title, type, doctor, clinic and file name, every word', () => {
    const lab = labDoc;
    const visit = visitDoc;
    expect(matchesSearch(lab, 'quest')).toBe(true);
    expect(matchesSearch(lab, 'lab report')).toBe(true);
    expect(matchesSearch(visit, 'lin asthma')).toBe(true);
    expect(matchesSearch(visit, 'lin quest')).toBe(false);
    expect(matchesSearch(visit, 'visit.pdf')).toBe(true);
    expect(matchesSearch(visit, '   ')).toBe(true);
  });

  it('filters by type and offers only the types present, in a steady order', () => {
    expect(
      filterDocuments(docs, { query: '', types: ['Visit note'], showOlder: false }).map(
        (e) => e.id,
      ),
    ).toEqual(['visit']);
    expect(documentTypesPresent(docs.filter(isCurrentDocument))).toEqual([
      'Visit note',
      'Lab report',
    ]);
  });
});

describe('editing and removing a document', () => {
  const uploaded = (): DocumentReference => ({
    ...buildDocumentReference({
      ...base,
      title: 'Allergy test',
      date: '2026-11-20',
      author: { reference: 'Organization/quest', display: 'Quest Diagnostics' },
    }),
    id: 'doc1',
  });

  it('lets the family change only what they added', () => {
    expect(canChangeDocument(uploaded())).toBe(true);
    expect(canChangeDocument({ ...uploaded(), meta: { source: sourceUri('epic', 'x.org') } })).toBe(
      false,
    );
    expect(canChangeDocument({ ...uploaded(), meta: {} })).toBe(false);
  });

  it('reads the details back for the form, leaving a file-name title empty', () => {
    expect(documentDetails(uploaded())).toEqual({
      typeCode: '11502-2',
      title: 'Allergy test',
      date: '2026-11-20',
      from: 'Quest Diagnostics',
    });
    const untitled = { ...uploaded(), description: 'scan.pdf' };
    expect(documentDetails(untitled).title).toBe('');
  });

  it('changes the details but never the file', () => {
    const doc = uploaded();
    const edited = withDocumentDetails(
      doc,
      { typeCode: '11506-3', title: '', date: '', from: 'Dr. Elena Lin' },
      [{ label: 'Dr. Elena Lin', reference: 'Practitioner/lin' }],
    );
    expect(edited.id).toBe('doc1');
    expect(edited.content).toEqual(doc.content);
    expect(edited.type?.coding?.[0]?.code).toBe('11506-3');
    // An emptied title falls back to the file name.
    expect(edited.description).toBe('scan.pdf');
    expect(edited.context).toBeUndefined();
    expect(edited.author).toEqual([{ reference: 'Practitioner/lin', display: 'Dr. Elena Lin' }]);
    expect(edited.status).toBe('current');
  });

  it('keeps who it is from when the name is unchanged, and drops it when cleared', () => {
    const current = { reference: 'Organization/quest', display: 'Quest Diagnostics' };
    expect(resolveAuthor('quest diagnostics', [], current)).toBe(current);
    expect(resolveAuthor('Dr. Kim', [], current)).toEqual({ display: 'Dr. Kim' });
    expect(resolveAuthor('  ', [], current)).toBeUndefined();
  });

  it('removes by marking entered in error, keeping the record and file', () => {
    const removed = removedDocument(uploaded());
    expect(removed.status).toBe('entered-in-error');
    expect(removed.content).toEqual(uploaded().content);
  });
});
