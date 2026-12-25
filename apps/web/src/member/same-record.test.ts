import { CVX_SYSTEM, HIDDEN_TAG, SEPARATE_TAG, SNOMED_SYSTEM, sourceUri } from '@boshi/fhir-model';
import type { AllergyIntolerance, Coding, Immunization } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  allergyItem,
  immunizationItem,
  medicationItem,
  visitItem,
  type RecordItem,
} from './records.ts';
import { alsoFrom, recordsOf, withoutCopies } from './same-record.ts';

const FAMILY = sourceUri('manual');
const EPIC = sourceUri('epic', 'https://epic.test/R4');
const OTHER = sourceUri('epic', 'https://other.test/R4');

const patient = { reference: 'Patient/jane' };
let next = 0;
const meta = (source: string, updated = '2026-01-01T00:00:00Z') => ({
  id: `r${String(next++)}`,
  meta: { source, lastUpdated: updated },
});

const allergy = (source: string, text: string, extra: Partial<AllergyIntolerance> = {}) =>
  allergyItem({
    resourceType: 'AllergyIntolerance',
    ...meta(source),
    patient,
    code: { text },
    clinicalStatus: { coding: [{ code: 'active' }] },
    ...extra,
  });

const vaccine = (source: string, coding: Coding, date: string, extra: Partial<Immunization> = {}) =>
  immunizationItem({
    resourceType: 'Immunization',
    ...meta(source),
    status: 'completed',
    patient,
    vaccineCode: { coding: [coding], text: `Named by ${source}` },
    occurrenceDateTime: date,
    ...extra,
  });

const medicine = (source: string, dose?: string) =>
  medicationItem({
    resourceType: 'MedicationRequest',
    ...meta(source),
    status: 'active',
    intent: 'order',
    subject: patient,
    medicationCodeableConcept: { text: 'Cetirizine' },
    ...(dose ? { dosageInstruction: [{ text: dose }] } : {}),
  });

const visit = (source: string, start: string, who?: string) =>
  visitItem({
    encounter: {
      resourceType: 'Encounter',
      ...meta(source),
      status: 'finished',
      class: { code: 'AMB' },
      type: [{ text: 'Office Visit' }],
      period: { start },
      ...(who ? { participant: [{ individual: { display: who } }] } : {}),
    },
    procedures: [],
  });

const count = (...items: RecordItem[]) => withoutCopies(items).length;

const FLU = { system: CVX_SYSTEM, code: '150' };
const MMR = { system: CVX_SYSTEM, code: '03' };

describe('withoutCopies', () => {
  it('shows what two sources report as one entry, the newest, with the other along', () => {
    const typed = allergy(FAMILY, 'Penicillin', {
      reaction: [{ manifestation: [{ text: 'Hives' }], severity: 'severe' }],
    });
    const sent = allergy(EPIC, 'penicillin ', {
      ...meta(EPIC, '2026-02-01T00:00:00Z'),
      code: { text: 'penicillin ', coding: [{ system: SNOMED_SYSTEM, code: '91936005' }] },
    });
    const [entry, ...rest] = withoutCopies([typed, sent]);
    expect(rest).toEqual([]);
    expect(entry?.id).toBe(sent.id);
    expect(entry?.copies?.map((c) => c.id)).toEqual([typed.id]);
    // A warning from any source shows.
    expect(entry?.badges?.map((b) => b.label)).toEqual(['Severe', 'Active']);
    expect(entry && recordsOf(entry).map((r) => r.id)).toEqual([sent.id, typed.id]);
  });

  it('goes by the code when both have one, whatever the names', () => {
    expect(count(vaccine(FAMILY, FLU, '2025-10-01'), vaccine(EPIC, FLU, '2025-10-01'))).toBe(1);
    const named = (coding: Coding) => ({ vaccineCode: { text: 'Vaccine', coding: [coding] } });
    expect(
      count(
        vaccine(FAMILY, MMR, '2025-10-01', named(MMR)),
        vaccine(EPIC, FLU, '2025-10-01', named(FLU)),
      ),
    ).toBe(2);
  });

  it('keeps things done on one day apart unless both give that full day', () => {
    expect(count(vaccine(FAMILY, FLU, '2025-10-01'), vaccine(EPIC, FLU, '2025-10-02'))).toBe(2);
    expect(count(vaccine(FAMILY, FLU, '2025-10'), vaccine(EPIC, FLU, '2025-10'))).toBe(2);
    expect(
      count(
        vaccine(FAMILY, FLU, '2025-10-01', { lotNumber: 'A1' }),
        vaccine(EPIC, FLU, '2025-10-01', { lotNumber: 'B2' }),
      ),
    ).toBe(2);
  });

  it('lets something ongoing match without a start date, but not with two different ones', () => {
    const since = (source: string, onsetDateTime: string) =>
      allergy(source, 'Peanut', { onsetDateTime });
    expect(count(allergy(FAMILY, 'Peanut'), since(EPIC, '2020-05-01'))).toBe(1);
    expect(count(since(FAMILY, '2020'), since(EPIC, '2020-05-01'))).toBe(1);
    expect(count(since(FAMILY, '2019'), since(EPIC, '2020-05-01'))).toBe(2);
    // Which of the two the undated one is can't be told, so all three show.
    expect(
      count(allergy(FAMILY, 'Peanut'), since(EPIC, '2020-05-01'), since(OTHER, '2015-01-01')),
    ).toBe(3);
  });

  it('keeps apart what differs in a way that matters', () => {
    const ended = allergy(EPIC, 'Peanut', { clinicalStatus: { coding: [{ code: 'resolved' }] } });
    expect(count(allergy(FAMILY, 'Peanut'), ended)).toBe(2);
    expect(count(allergy(FAMILY, 'Peanut'), allergy(EPIC, 'Peanut oil'))).toBe(2);
    expect(count(medicine(FAMILY, '5 mg daily'), medicine(EPIC, '10 mg daily'))).toBe(2);
    expect(count(medicine(FAMILY, '5 mg daily'), medicine(EPIC))).toBe(1);
  });

  it('never folds what one source lists twice', () => {
    const twice = [allergy(EPIC, 'Peanut'), allergy(EPIC, 'Peanut')];
    expect(count(...twice)).toBe(2);
    expect(count(...twice, allergy(FAMILY, 'Peanut'))).toBe(3);
  });

  it('matches visits by day, kind, doctor and time', () => {
    const morning = '2026-05-21T09:00:00Z';
    expect(count(visit(EPIC, morning, 'Dr. Lin'), visit(OTHER, morning, 'Dr. Lin'))).toBe(1);
    expect(count(visit(EPIC, morning, 'Dr. Lin'), visit(OTHER, morning, 'Dr. Wu'))).toBe(2);
    expect(count(visit(EPIC, morning), visit(OTHER, '2026-05-21T10:00:00Z'))).toBe(2);
  });

  it('puts three sources together', () => {
    const [entry] = withoutCopies([FAMILY, EPIC, OTHER].map((s) => allergy(s, 'Peanut')));
    expect(entry?.copies).toHaveLength(2);
  });

  it('leaves alone what the family said is not the same', () => {
    const apart = allergy(EPIC, 'Peanut', { meta: { source: EPIC, tag: [SEPARATE_TAG] } });
    expect(count(allergy(FAMILY, 'Peanut'), apart)).toBe(2);
  });

  it('shows the copy that is not hidden, and is hidden only when all are', () => {
    const shown = allergy(FAMILY, 'Peanut');
    const hidden = {
      ...allergy(EPIC, 'Peanut', {
        meta: { source: EPIC, lastUpdated: '2026-09-01T00:00:00Z', tag: [HIDDEN_TAG] },
      }),
      hidden: true,
    };
    const [entry] = withoutCopies([hidden, shown]);
    expect(entry?.id).toBe(shown.id);
    expect(entry?.hidden).toBeUndefined();
    expect(withoutCopies([hidden, { ...shown, hidden: true }])[0]?.hidden).toBe(true);
  });
});

it('says where a copy came from', () => {
  expect(alsoFrom(allergy(EPIC, 'x'))).toBe('also reported by Epic (epic.test)');
  expect(alsoFrom(allergy(FAMILY, 'x'))).toBe('also added by your family');
});
