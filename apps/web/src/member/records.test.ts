import {
  ALLERGY_END_DATE_EXTENSION_URL,
  HIDDEN_TAG,
  NEEDS_REVIEW_TAG,
  sourceUri,
} from '@boshi/fhir-model';
import { describe, expect, it } from 'vitest';
import {
  allergyItem,
  conditionItem,
  currentBloodType,
  describeSource,
  isFamilyEntered,
  isShown,
  documentItem,
  formatRecordDate,
  immunizationItem,
  medicationItem,
  procedureItem,
  sortForSummary,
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
    expect(item).toMatchObject({
      id: 'm1',
      title: 'Amoxicillin 250 MG',
      date: '2025-02-01',
      detail: 'Twice a day',
      source: 'Added by your family',
      needsReview: true,
      badges: [{ label: 'Ended', tone: 'neutral' }],
      inactive: true,
    });
    expect(item.resource?.id).toBe('m1');
  });

  it('decides whether a medicine ended from its end date', () => {
    const today = new Date('2026-12-23T12:00:00');
    const med = (end: string | undefined) =>
      medicationItem(
        {
          resourceType: 'MedicationRequest',
          status: 'active',
          intent: 'plan',
          subject: patient,
          medicationCodeableConcept: { text: 'Amoxicillin' },
          dosageInstruction: [
            {
              timing: {
                repeat: { boundsPeriod: { start: '2026-12-01', ...(end ? { end } : {}) } },
              },
            },
          ],
        },
        today,
      );
    const over = med('2026-12-10');
    expect(over.badges).toEqual([{ label: 'Ended Dec 10, 2026', tone: 'neutral' }]);
    expect(over.inactive).toBe(true);
    expect(over.detail).toBe('Dec 1, 2026 – Dec 10, 2026');
    expect(over.facts).toContainEqual({ label: 'Start date', value: 'Dec 1, 2026' });
    expect(over.facts).toContainEqual({ label: 'End date', value: 'Dec 10, 2026' });
    expect(med('2027-01-03').badges).toEqual([
      { label: 'Active', tone: 'good' },
      { label: 'Until Jan 3, 2027', tone: 'neutral' },
    ]);
    expect(med(undefined)).toMatchObject({
      badges: [{ label: 'Active', tone: 'good' }],
      detail: 'Since Dec 1, 2026',
    });
    expect(med(undefined).inactive).toBeUndefined();
  });

  it('describes a medicine statement', () => {
    const item = medicationItem({
      resourceType: 'MedicationStatement',
      status: 'active',
      subject: patient,
      medicationReference: { display: 'Vitamin D' },
      effectivePeriod: { start: '2024-05-01' },
    });
    expect(item).toMatchObject({
      title: 'Vitamin D',
      date: '2024-05-01',
      detail: 'Since May 1, 2024',
      badges: [{ label: 'Active', tone: 'good' }],
    });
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
    ).toMatchObject({ title: 'MMR', date: '2019-04-01', detail: 'Apr 1, 2019' });
  });

  it('describes an allergy with its reaction', () => {
    const item = allergyItem({
      resourceType: 'AllergyIntolerance',
      patient,
      code: { text: 'Peanut' },
      criticality: 'high',
      reaction: [{ manifestation: [{ text: 'Hives' }] }],
    });
    expect(item.detail).toBe('Reaction: Hives');
    expect(item.badges).toEqual([{ label: 'High risk', tone: 'attention' }]);
    const severe = allergyItem({
      resourceType: 'AllergyIntolerance',
      patient,
      code: { text: 'Penicillin' },
      clinicalStatus: { coding: [{ code: 'inactive' }] },
      reaction: [{ manifestation: [{ text: 'Rash' }], severity: 'severe' }],
    });
    expect(severe.badges).toEqual([
      { label: 'Severe', tone: 'attention' },
      { label: 'Ended', tone: 'neutral' },
    ]);
    expect(severe.inactive).toBe(true);
    expect(severe.facts).toContainEqual({ label: 'How bad', value: 'Severe' });
    const outgrown = allergyItem({
      resourceType: 'AllergyIntolerance',
      patient,
      code: { text: 'Eggs' },
      clinicalStatus: { coding: [{ code: 'inactive' }] },
      onsetDateTime: '2019-01-01',
      extension: [{ url: ALLERGY_END_DATE_EXTENSION_URL, valueDate: '2024-09-01' }],
    });
    expect(outgrown.badges).toEqual([{ label: 'Ended Sep 1, 2024', tone: 'neutral' }]);
    expect(outgrown.facts).toContainEqual({ label: 'End date', value: 'Sep 1, 2024' });
  });

  it('describes a condition as active or ended, from its dates', () => {
    const condition = (code: string, abatementDateTime?: string) =>
      conditionItem({
        resourceType: 'Condition',
        subject: patient,
        code: { coding: [{ code: 'J45' }] },
        clinicalStatus: { coding: [{ code }] },
        onsetDateTime: '2019-03-01',
        ...(abatementDateTime ? { abatementDateTime } : {}),
      });
    expect(condition('active')).toMatchObject({
      title: 'J45',
      badges: [{ label: 'Active', tone: 'good' }],
      detail: 'Since Mar 1, 2019',
    });
    expect(condition('resolved')).toMatchObject({
      badges: [{ label: 'Ended', tone: 'neutral' }],
      inactive: true,
    });
    expect(condition('resolved', '2020-05-01')).toMatchObject({
      badges: [{ label: 'Ended May 1, 2020', tone: 'neutral' }],
      detail: 'Mar 1, 2019 – May 1, 2020',
      inactive: true,
    });
  });

  it('hides records the family hid or marked as entered in error', () => {
    const allergy = { resourceType: 'AllergyIntolerance' as const, patient };
    expect(isShown(allergy)).toBe(true);
    expect(isShown({ ...allergy, meta: { tag: [HIDDEN_TAG] } })).toBe(false);
    expect(
      isShown({ ...allergy, verificationStatus: { coding: [{ code: 'entered-in-error' }] } }),
    ).toBe(false);
    expect(isFamilyEntered({ ...allergy, meta: { source: sourceUri('manual') } })).toBe(true);
    expect(isFamilyEntered({ ...allergy, meta: { source: sourceUri('epic') } })).toBe(false);
    expect(isFamilyEntered(allergy)).toBe(false);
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
    expect(item.eyes).toEqual([
      { label: 'Right eye (OD)', value: '-1.25 -0.50 × 180' },
      { label: 'Left eye (OS)', value: 'Plano add +2.00' },
    ]);
  });

  it('describes a procedure with when and who', () => {
    const item = procedureItem({
      resourceType: 'Procedure',
      status: 'completed',
      subject: patient,
      code: { text: 'Wisdom tooth removal' },
      performedDateTime: '2021-08-14',
      performer: [
        { actor: { display: 'Dr. Ito' } },
        { actor: { display: 'Pacific Oral Surgery' } },
      ],
    });
    expect(item).toMatchObject({
      title: 'Wisdom tooth removal',
      detail: 'Aug 14, 2021 · Dr. Ito, Pacific Oral Surgery',
    });
    expect(item.badges).toBeUndefined();
    expect(
      procedureItem({ resourceType: 'Procedure', status: 'preparation', subject: patient }).badges,
    ).toEqual([{ label: 'Planned', tone: 'neutral' }]);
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

describe('sortForSummary', () => {
  it('lists current items first, each group newest first', () => {
    const items = [
      { id: 'old', title: 'A', date: '2020-01-01', needsReview: false },
      { id: 'stopped', title: 'B', date: '2026-01-01', needsReview: false, inactive: true },
      { id: 'new', title: 'C', date: '2025-01-01', needsReview: false },
    ];
    expect(sortForSummary(items).map((i) => i.id)).toEqual(['new', 'old', 'stopped']);
  });
});

describe('isShown', () => {
  it('hides records entered in error', () => {
    expect(
      isShown({ resourceType: 'Procedure', status: 'entered-in-error', subject: patient }),
    ).toBe(false);
    expect(
      isShown({
        resourceType: 'AllergyIntolerance',
        patient,
        verificationStatus: { coding: [{ code: 'entered-in-error' }] },
      }),
    ).toBe(false);
    expect(isShown({ resourceType: 'Procedure', status: 'completed', subject: patient })).toBe(
      true,
    );
  });
});

describe('currentBloodType', () => {
  const observation = (issued: string, code: string, extra = {}) => ({
    resourceType: 'Observation' as const,
    status: 'final' as const,
    code: { coding: [{ system: 'http://loinc.org', code: '882-1' }] },
    subject: patient,
    issued,
    valueCodeableConcept: { coding: [{ system: 'http://snomed.info/sct', code }] },
    ...extra,
  });

  it('shows the newest one entered', () => {
    expect(
      currentBloodType([
        observation('2025-01-01T00:00:00Z', '278147001'),
        observation('2026-06-01T00:00:00Z', '278154007'),
        observation('2026-12-01T00:00:00Z', '278149003', { status: 'entered-in-error' }),
      ])?.label,
    ).toBe('AB−');
  });

  it('reads LOINC answers and text, and is empty without any', () => {
    expect(
      currentBloodType([
        {
          ...observation('2025-01-01T00:00:00Z', ''),
          valueCodeableConcept: { coding: [{ system: 'http://loinc.org', code: 'LA21322-5' }] },
        },
      ])?.label,
    ).toBe('O−');
    expect(
      currentBloodType([
        { ...observation('2025-01-01T00:00:00Z', ''), valueCodeableConcept: { text: 'B pos' } },
      ])?.label,
    ).toBe('B pos');
    expect(currentBloodType([])).toBeUndefined();
  });
});
