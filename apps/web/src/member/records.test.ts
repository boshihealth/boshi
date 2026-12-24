import { NEEDS_REVIEW_TAG, sourceUri } from '@boshi/fhir-model';
import { describe, expect, it } from 'vitest';
import {
  allergyItem,
  conditionItem,
  describeSource,
  documentItem,
  formatRecordDate,
  immunizationItem,
  medicationItem,
  sortNewestFirst,
  visionItem,
} from './records.ts';

const patient = { reference: 'Patient/jane' };

describe('describeSource', () => {
  it('says plainly where a record came from', () => {
    expect(describeSource(sourceUri('manual'))).toBe('Added by your family');
    expect(describeSource(sourceUri('epic', 'https://fhir.example.org/api/FHIR/R4'))).toBe(
      'From Epic (fhir.example.org)',
    );
    expect(describeSource(sourceUri('cerner'))).toBe('From Cerner');
    expect(describeSource(sourceUri('epic', 'not a url'))).toBe('From Epic');
    expect(describeSource('https://elsewhere.example/app')).toBe('From another app');
    expect(describeSource(undefined)).toBeUndefined();
  });
});

describe('formatRecordDate', () => {
  it('formats full and partial dates without shifting the day', () => {
    expect(formatRecordDate('2025-03-14')).toBe('Mar 14, 2025');
    expect(formatRecordDate('2025-03')).toBe('Mar 2025');
    expect(formatRecordDate('2025')).toBe('2025');
    expect(formatRecordDate('2025-03-14T12:00:00Z')).toMatch(/Mar 1[345], 2025/);
    expect(formatRecordDate(undefined)).toBeUndefined();
    expect(formatRecordDate('sometime')).toBe('sometime');
  });
});

describe('sortNewestFirst', () => {
  it('puts the newest first and undated items last', () => {
    const items = [
      { id: 'a', title: 'A', date: '2020-01-01', needsReview: false },
      { id: 'b', title: 'B', needsReview: false },
      { id: 'c', title: 'C', date: '2024-06-01T10:00:00Z', needsReview: false },
      { id: 'd', title: 'D', date: '2022', needsReview: false },
    ];
    expect(sortNewestFirst(items).map((i) => i.id)).toEqual(['c', 'd', 'a', 'b']);
  });
});

describe('record items', () => {
  it('describes a medicine, with its dose and whether it stopped', () => {
    const item = medicationItem({
      resourceType: 'MedicationRequest',
      id: 'm1',
      status: 'stopped',
      intent: 'order',
      subject: patient,
      medicationCodeableConcept: { coding: [{ display: 'Amoxicillin 250 MG' }] },
      dosageInstruction: [{ text: 'Twice a day' }],
      authoredOn: '2025-02-01',
      meta: { source: sourceUri('manual'), tag: [NEEDS_REVIEW_TAG] },
    });
    expect(item).toEqual({
      id: 'm1',
      title: 'Amoxicillin 250 MG',
      date: '2025-02-01',
      detail: 'Twice a day · No longer taking',
      source: 'Added by your family',
      needsReview: true,
    });
  });

  it('describes a medicine statement', () => {
    const item = medicationItem({
      resourceType: 'MedicationStatement',
      status: 'active',
      subject: patient,
      medicationReference: { display: 'Vitamin D' },
      effectivePeriod: { start: '2024-05-01' },
    });
    expect(item).toMatchObject({ title: 'Vitamin D', date: '2024-05-01' });
    expect(item.detail).toBeUndefined();
  });

  it('describes a vaccine', () => {
    expect(
      immunizationItem({
        resourceType: 'Immunization',
        status: 'completed',
        patient,
        vaccineCode: { text: 'MMR' },
        occurrenceDateTime: '2019-04-01',
      }),
    ).toMatchObject({ title: 'MMR', date: '2019-04-01' });
  });

  it('describes an allergy with its reaction', () => {
    expect(
      allergyItem({
        resourceType: 'AllergyIntolerance',
        patient,
        code: { text: 'Peanut' },
        criticality: 'high',
        reaction: [{ manifestation: [{ text: 'Hives' }] }],
      }).detail,
    ).toBe('Reaction: Hives · Serious');
  });

  it('describes a condition as current or resolved', () => {
    const condition = (code: string) =>
      conditionItem({
        resourceType: 'Condition',
        subject: patient,
        code: { coding: [{ code: 'J45' }] },
        clinicalStatus: { coding: [{ code }] },
      });
    expect(condition('active')).toMatchObject({ title: 'J45', detail: 'Current' });
    expect(condition('resolved').detail).toBe('Resolved');
  });

  it('describes a glasses prescription per eye', () => {
    const item = visionItem({
      resourceType: 'VisionPrescription',
      status: 'active',
      created: '2026-11-02T10:00:00Z',
      patient,
      dateWritten: '2026-11-02',
      prescriber: { display: 'Dr. Ada Lee' },
      lensSpecification: [
        {
          product: { coding: [{ code: 'lens' }] },
          eye: 'right',
          sphere: -1.25,
          cylinder: -0.5,
          axis: 180,
        },
        { product: { coding: [{ code: 'lens' }] }, eye: 'left', sphere: 0, add: 2 },
      ],
    });
    expect(item.title).toBe('Glasses prescription');
    expect(item.detail).toBe('Right: -1.25 -0.50 × 180 · Left: Plano add +2.00 · By Dr. Ada Lee');
  });

  it('describes a document by its title and type', () => {
    const item = documentItem({
      resourceType: 'DocumentReference',
      status: 'superseded',
      subject: patient,
      description: 'Allergy test',
      type: { coding: [{ system: 'http://loinc.org', code: '11502-2' }] },
      date: '2026-12-01T10:00:00Z',
      context: { period: { start: '2026-11-20' } },
      content: [{ attachment: { title: 'scan.pdf' } }],
    });
    expect(item).toMatchObject({
      title: 'Allergy test',
      date: '2026-11-20',
      detail: 'Lab report · Replaced by a newer version',
    });
  });
});
