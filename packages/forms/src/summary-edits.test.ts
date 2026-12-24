import { ALLERGY_END_DATE_EXTENSION_URL, sourceUri } from '@boshi/fhir-model';
import type {
  AllergyIntolerance,
  Condition,
  Encounter,
  Immunization,
  MedicationRequest,
  Observation,
  Procedure,
  Provenance,
  QuestionnaireResponse,
  Resource,
  VisionPrescription,
} from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  allergyEndDate,
  allergyFromResponse,
  allergyInput,
  buildAllergyResponse,
  emptyAllergy,
  validateAllergy,
} from './allergy.ts';
import { bloodTypeFromResponse, bloodTypeInput, buildBloodTypeResponse } from './blood-type.ts';
import { checkDates } from './common.ts';
import {
  buildConditionResponse,
  conditionFromResponse,
  conditionInput,
  emptyCondition,
  validateCondition,
} from './condition.ts';
import {
  buildMedicationResponse,
  emptyMedication,
  medicationFromResponse,
  medicationInput,
} from './medication.ts';
import { buildProcedureResponse, procedureFromResponse, procedureInput } from './procedure.ts';
import {
  canMarkEnteredInError,
  hideTransaction,
  unhideTransaction,
  isHidden,
  markEnteredInError,
  removalTransaction,
} from './remove.ts';
import { buildVaccineResponse, vaccineFromResponse, vaccineInput } from './vaccine.ts';
import {
  buildVisionPrescriptionResponse,
  emptyEye,
  emptyVisionPrescription,
  visionPrescriptionFromResponse,
  visionPrescriptionInput,
} from './vision-prescription.ts';

const patient = { reference: 'Patient/jane' };
const parent = { reference: 'Practitioner/john' };
const NOW = '2026-12-23T10:00:00.000Z';
const TODAY = new Date(NOW);
const MANUAL = sourceUri('manual');

function sequentialIds() {
  let n = 0;
  return () => `id-${String(++n)}`;
}

/** The resource of a bundle entry of the given type. */
function recordOf<T extends Resource>(
  bundle: { entry?: { resource?: Resource }[] },
  type: T['resourceType'],
) {
  return bundle.entry?.find((e) => e.resource?.resourceType === type)?.resource as T;
}

describe('start and end dates', () => {
  it('are optional, never in the future, and the end is not before the start', () => {
    expect(checkDates('', '', { today: TODAY })).toEqual({});
    expect(checkDates('2026-01-02', '2026-01-02', { today: TODAY })).toEqual({});
    expect(checkDates('2026-01-02', '2026-01-01', { today: TODAY })).toEqual({
      end: "The end date can't be before the start date.",
    });
    expect(checkDates('', '2027-01-01', { today: TODAY })).toEqual({
      end: 'The date cannot be in the future.',
    });
    expect(checkDates('', '2027-01-01', { today: TODAY, futureEnd: true })).toEqual({});
    expect(checkDates('2027-01-01', '', { today: TODAY })).toEqual({
      start: 'The date cannot be in the future.',
    });
  });
});

describe('medication: dates and editing', () => {
  const vitaminD = {
    ...emptyMedication(),
    name: 'Vitamin D3',
    dose: '1 softgel',
    start: '2025-03-14',
  };
  const convert = (end: string) =>
    recordOf<MedicationRequest>(
      medicationFromResponse(buildMedicationResponse({ ...vitaminD, end }, patient, NOW), {
        now: NOW,
        newId: sequentialIds(),
      }),
      'MedicationRequest',
    );

  it('maps the end date to the status: reached ends it, ahead or none keeps it active', () => {
    const stopped = convert('2026-06-30');
    expect(stopped.status).toBe('stopped');
    expect(stopped.dosageInstruction?.[0]?.timing?.repeat?.boundsPeriod).toEqual({
      start: '2025-03-14',
      end: '2026-06-30',
    });
    expect(convert('2026-12-23').status).toBe('stopped');
    expect(convert('2027-01-02').status).toBe('active');
    expect(convert('').status).toBe('active');
  });

  it('fills the form from a saved medicine and updates the same record and response', () => {
    const saved: MedicationRequest = {
      ...convert(''),
      id: 'med1',
      meta: { versionId: '3', source: MANUAL },
    };
    const input = medicationInput(saved);
    expect(input).toEqual({ ...vitaminD, end: '' });

    const edited = buildMedicationResponse({ ...input, end: '2026-12-01' }, patient, NOW, parent);
    const bundle = medicationFromResponse(edited, {
      now: NOW,
      newId: sequentialIds(),
      existing: { records: [saved], responseId: 'qr1' },
    });
    const [qrEntry, recordEntry, provEntry] = bundle.entry ?? [];
    expect(qrEntry?.request).toEqual({ method: 'PUT', url: 'QuestionnaireResponse/qr1' });
    expect(qrEntry?.resource).toMatchObject({ id: 'qr1', status: 'completed', author: parent });
    expect(recordEntry?.request).toEqual({
      method: 'PUT',
      url: 'MedicationRequest/med1',
      ifMatch: 'W/"3"',
    });
    expect(recordEntry?.resource).toMatchObject({ id: 'med1', status: 'stopped' });
    const provenance = provEntry?.resource as Provenance;
    expect(provEntry?.request?.method).toBe('POST');
    expect(provenance.activity?.coding?.[0]?.code).toBe('UPDATE');
    expect(provenance.target).toEqual([
      { reference: 'MedicationRequest/med1' },
      { reference: 'QuestionnaireResponse/qr1' },
    ]);
    expect(provenance.entity?.[0]?.what).toEqual({ reference: 'QuestionnaireResponse/qr1' });
    expect(provenance.agent[0]?.who).toEqual(parent);
  });

  it('saves a new response when the original one is unknown, and keeps when it was written', () => {
    const saved: MedicationRequest = {
      resourceType: 'MedicationRequest',
      id: 'med2',
      status: 'active',
      intent: 'plan',
      subject: patient,
      authoredOn: '2020-01-01T00:00:00Z',
    };
    const bundle = medicationFromResponse(
      buildMedicationResponse({ ...emptyMedication(), name: 'Iron' }, patient, NOW),
      { now: NOW, newId: sequentialIds(), existing: { records: [saved] } },
    );
    expect(bundle.entry?.map((e) => e.request)).toEqual([
      { method: 'POST', url: 'QuestionnaireResponse' },
      { method: 'PUT', url: 'MedicationRequest/med2' },
      { method: 'POST', url: 'Provenance' },
    ]);
    expect(bundle.entry?.[1]?.resource).toMatchObject({ authoredOn: '2020-01-01T00:00:00Z' });
  });
});

describe('allergy: optional fields, dates and editing', () => {
  it('lets a severity be saved without a reaction, marking the manifestation unknown', () => {
    const input = { ...emptyAllergy(), substance: 'Peanuts', severity: 'severe' as const };
    expect(validateAllergy(input, TODAY)).toEqual({});
    const record = recordOf<AllergyIntolerance>(
      allergyFromResponse(buildAllergyResponse(input, patient, NOW), { now: NOW }),
      'AllergyIntolerance',
    );
    expect(record.reaction).toEqual([
      {
        manifestation: [
          {
            extension: [
              {
                url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
                valueCode: 'unknown',
              },
            ],
          },
        ],
        severity: 'severe',
      },
    ]);
    expect(allergyInput(record)).toMatchObject({ reaction: '', severity: 'severe' });
  });

  it('checks the dates', () => {
    const peanuts = { ...emptyAllergy(), substance: 'Peanuts' };
    expect(validateAllergy({ ...peanuts, start: '2024-01-01', end: '2023-01-01' }, TODAY)).toEqual({
      end: "The end date can't be before the start date.",
    });
    expect(validateAllergy({ ...peanuts, end: '2027-01-01' }, TODAY)).toEqual({
      end: 'The date cannot be in the future.',
    });
  });

  it('keeps the end date in an extension and makes the allergy inactive', () => {
    const record = recordOf<AllergyIntolerance>(
      allergyFromResponse(
        buildAllergyResponse(
          { ...emptyAllergy(), substance: 'Eggs', start: '2019-01-01', end: '2024-09-01' },
          patient,
          NOW,
        ),
        { now: NOW },
      ),
      'AllergyIntolerance',
    );
    expect(record.clinicalStatus?.coding?.[0]?.code).toBe('inactive');
    expect(record.onsetDateTime).toBe('2019-01-01');
    expect(record.extension).toEqual([
      { url: ALLERGY_END_DATE_EXTENSION_URL, valueDate: '2024-09-01' },
    ]);
    expect(allergyEndDate(record)).toBe('2024-09-01');
  });

  it('edits an allergy in place, keeping when it was first recorded', () => {
    const saved: AllergyIntolerance = {
      ...recordOf<AllergyIntolerance>(
        allergyFromResponse(
          buildAllergyResponse({ ...emptyAllergy(), substance: 'Eggs' }, patient, NOW),
          { now: NOW },
        ),
        'AllergyIntolerance',
      ),
      id: 'a1',
      recordedDate: '2020-01-01T00:00:00Z',
    };
    const input = allergyInput(saved);
    expect(input).toEqual({ ...emptyAllergy(), substance: 'Eggs' });
    const bundle = allergyFromResponse(
      buildAllergyResponse({ ...input, end: '2025-02-02' }, patient, NOW),
      { now: NOW, existing: { records: [saved] } },
    );
    const record = recordOf<AllergyIntolerance>(bundle, 'AllergyIntolerance');
    expect(record.id).toBe('a1');
    expect(record.recordedDate).toBe('2020-01-01T00:00:00Z');
    expect(record.clinicalStatus?.coding?.[0]?.code).toBe('inactive');
    expect(allergyInput(record).end).toBe('2025-02-02');
  });
});

describe('condition: dates and editing', () => {
  it('checks the end date against the start date', () => {
    const flu = { ...emptyCondition(), name: 'Flu', start: '2026-02-01' };
    expect(validateCondition({ ...flu, end: '2026-01-01' }, TODAY)).toEqual({
      end: "The end date can't be before the start date.",
    });
    expect(validateCondition({ ...flu, end: '2026-02-01' }, TODAY)).toEqual({});
  });

  it('edits a condition in place: an end date resolves it', () => {
    const saved: Condition = {
      ...recordOf<Condition>(
        conditionFromResponse(
          buildConditionResponse(
            { ...emptyCondition(), name: 'Asthma', start: '2019-03-01', notes: 'Inhaler' },
            patient,
            NOW,
          ),
          { now: NOW },
        ),
        'Condition',
      ),
      id: 'c1',
      meta: { versionId: '1' },
    };
    expect(saved.clinicalStatus?.coding?.[0]?.code).toBe('active');
    const input = conditionInput(saved);
    expect(input).toEqual({ name: 'Asthma', start: '2019-03-01', end: '', notes: 'Inhaler' });
    const bundle = conditionFromResponse(
      buildConditionResponse({ ...input, end: '2026-01-05' }, patient, NOW),
      { now: NOW, existing: { records: [saved] } },
    );
    expect(bundle.entry?.[1]?.request).toEqual({
      method: 'PUT',
      url: 'Condition/c1',
      ifMatch: 'W/"1"',
    });
    expect(bundle.entry?.[1]?.resource).toMatchObject({
      id: 'c1',
      clinicalStatus: { coding: [{ code: 'resolved' }] },
      onsetDateTime: '2019-03-01',
      abatementDateTime: '2026-01-05',
    });
  });
});

describe('editing the other forms', () => {
  it('fills and updates a procedure in place', () => {
    const procedure: Procedure = {
      resourceType: 'Procedure',
      id: 'p1',
      status: 'completed',
      subject: patient,
      code: { text: 'Tonsils out' },
      performedDateTime: '2021-08-14',
      performer: [{ actor: { display: 'Dr. Ito' } }],
    };
    const input = procedureInput(procedure);
    expect(input).toEqual({
      name: 'Tonsils out',
      date: '2021-08-14',
      performer: 'Dr. Ito',
      notes: '',
    });
    const bundle = procedureFromResponse(
      buildProcedureResponse({ ...input, date: '2021-08-15' }, patient, NOW),
      { now: NOW, existing: { records: [procedure] } },
    );
    expect(recordOf<Procedure>(bundle, 'Procedure')).toMatchObject({
      id: 'p1',
      performedDateTime: '2021-08-15',
    });
  });

  it('fills and updates a vaccine in place, keeping when it was recorded', () => {
    const vaccine: Immunization = {
      resourceType: 'Immunization',
      id: 'v1',
      status: 'completed',
      patient,
      vaccineCode: { text: 'Flu (influenza)' },
      occurrenceDateTime: '2026-10-12',
      recorded: '2026-10-12T09:00:00Z',
    };
    const input = vaccineInput(vaccine);
    expect(input).toEqual({ name: 'Flu (influenza)', date: '2026-10-12', where: '' });
    const bundle = vaccineFromResponse(buildVaccineResponse(input, patient, NOW), {
      now: NOW,
      existing: { records: [vaccine] },
    });
    expect(recordOf<Immunization>(bundle, 'Immunization')).toMatchObject({
      id: 'v1',
      recorded: '2026-10-12T09:00:00Z',
      vaccineCode: { coding: [{ code: '88' }] },
    });
  });

  it('corrects a blood type in place', () => {
    const blood: Observation = {
      ...recordOf<Observation>(
        bloodTypeFromResponse(
          buildBloodTypeResponse({ type: 'O+', date: '2020-02-03' }, patient, NOW),
          { now: NOW },
        ),
        'Observation',
      ),
      id: 'o1',
    };
    const input = bloodTypeInput(blood);
    expect(input).toEqual({ type: 'O+', date: '2020-02-03' });
    const bundle = bloodTypeFromResponse(
      buildBloodTypeResponse({ ...input, type: 'A+' }, patient, NOW),
      { now: NOW, existing: { records: [blood] } },
    );
    expect(bundle.entry?.[1]?.request).toEqual({ method: 'PUT', url: 'Observation/o1' });
    expect(recordOf<Observation>(bundle, 'Observation').valueCodeableConcept?.text).toBe('A+');
  });

  it('fills and updates a vision prescription and its eye exam in place', () => {
    const first = visionPrescriptionFromResponse(
      buildVisionPrescriptionResponse(
        {
          ...emptyVisionPrescription(),
          date: '2026-11-02',
          doctor: 'Dr. Lee',
          right: { ...emptyEye(), sphere: '-1.25', cylinder: '-0.5', axis: '180' },
          notes: 'Screens',
        },
        patient,
        NOW,
      ),
      { now: NOW, newId: sequentialIds() },
    );
    const encounter = { ...recordOf<Encounter>(first, 'Encounter'), id: 'e1' };
    const vp = {
      ...recordOf<VisionPrescription>(first, 'VisionPrescription'),
      id: 'vp1',
      encounter: { reference: 'Encounter/e1' },
    };
    const input = visionPrescriptionInput(vp);
    expect(input).toMatchObject({
      date: '2026-11-02',
      doctor: 'Dr. Lee',
      product: 'lens',
      right: { sphere: '-1.25', cylinder: '-0.50', axis: '180', add: '' },
      left: emptyEye(),
      notes: 'Screens',
    });
    const bundle = visionPrescriptionFromResponse(
      buildVisionPrescriptionResponse({ ...input, doctor: 'Dr. Park' }, patient, NOW),
      { now: NOW, newId: sequentialIds(), existing: { records: [encounter, vp], responseId: 'q' } },
    );
    expect(bundle.entry?.map((e) => e.request)).toEqual([
      { method: 'PUT', url: 'QuestionnaireResponse/q' },
      { method: 'PUT', url: 'Encounter/e1' },
      { method: 'PUT', url: 'VisionPrescription/vp1' },
      { method: 'POST', url: 'Provenance' },
    ]);
    expect(recordOf<VisionPrescription>(bundle, 'VisionPrescription')).toMatchObject({
      encounter: { reference: 'Encounter/e1' },
      prescriber: { display: 'Dr. Park' },
    });
    expect(recordOf<QuestionnaireResponse>(bundle, 'QuestionnaireResponse').encounter).toEqual({
      reference: 'Encounter/e1',
    });
  });
});

describe('removing and hiding records', () => {
  it('marks records with a status entered-in-error, with a Provenance', () => {
    const med: MedicationRequest = {
      resourceType: 'MedicationRequest',
      id: 'm1',
      meta: { versionId: '2' },
      status: 'active',
      intent: 'plan',
      subject: patient,
    };
    const qr: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      id: 'qr1',
      status: 'completed',
    };
    const bundle = removalTransaction([med, qr], {
      author: parent,
      now: NOW,
      newId: sequentialIds(),
    });
    expect(bundle.entry?.map((e) => e.request)).toEqual([
      { method: 'PUT', url: 'MedicationRequest/m1', ifMatch: 'W/"2"' },
      { method: 'PUT', url: 'QuestionnaireResponse/qr1' },
      { method: 'POST', url: 'Provenance' },
    ]);
    expect(bundle.entry?.[0]?.resource).toMatchObject({ status: 'entered-in-error' });
    expect(bundle.entry?.[1]?.resource).toMatchObject({ status: 'entered-in-error' });
    const provenance = bundle.entry?.[2]?.resource as Provenance;
    expect(provenance.activity?.coding?.[0]?.code).toBe('NULLIFY');
    expect(provenance.agent[0]?.who).toEqual(parent);
    expect(provenance.target).toEqual([
      { reference: 'MedicationRequest/m1' },
      { reference: 'QuestionnaireResponse/qr1' },
    ]);
    for (const type of ['Immunization', 'Procedure', 'Observation', 'VisionPrescription']) {
      expect(markEnteredInError({ resourceType: type } as Resource)).toMatchObject({
        status: 'entered-in-error',
      });
    }
  });

  it('marks conditions and allergies through verificationStatus, dropping clinicalStatus', () => {
    const condition = markEnteredInError<Condition>({
      resourceType: 'Condition',
      subject: patient,
      clinicalStatus: { coding: [{ code: 'active' }] },
    });
    expect(condition.clinicalStatus).toBeUndefined();
    expect(condition.verificationStatus?.coding?.[0]).toMatchObject({
      system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
      code: 'entered-in-error',
    });
    const allergy = markEnteredInError<AllergyIntolerance>({
      resourceType: 'AllergyIntolerance',
      patient,
      clinicalStatus: { coding: [{ code: 'active' }] },
    });
    expect(allergy.clinicalStatus).toBeUndefined();
    expect(allergy.verificationStatus?.coding?.[0]?.code).toBe('entered-in-error');
    expect(canMarkEnteredInError({ resourceType: 'Patient' })).toBe(false);
    expect(() => markEnteredInError({ resourceType: 'Patient' })).toThrow();
  });

  it('hides a portal record with a tag, leaving its content alone', () => {
    const allergy: AllergyIntolerance = {
      resourceType: 'AllergyIntolerance',
      id: 'a9',
      meta: { versionId: '4', source: 'epic', tag: [{ system: 'x', code: 'y' }] },
      patient,
      code: { text: 'Latex' },
    };
    const bundle = hideTransaction(allergy);
    const hidden = bundle.entry?.[0]?.resource as AllergyIntolerance;
    expect(bundle.entry?.[0]?.request).toEqual({
      method: 'PUT',
      url: 'AllergyIntolerance/a9',
      ifMatch: 'W/"4"',
    });
    expect(hidden.code).toEqual({ text: 'Latex' });
    expect(isHidden(hidden)).toBe(true);
    expect(hidden.meta?.tag).toContainEqual({ system: 'x', code: 'y' });
    expect(isHidden(allergy)).toBe(false);
  });

  it('shows a hidden record again, keeping its other tags and content', () => {
    const allergy: AllergyIntolerance = {
      resourceType: 'AllergyIntolerance',
      id: 'a9',
      meta: { versionId: '4', source: 'epic', tag: [{ system: 'x', code: 'y' }] },
      patient,
      code: { text: 'Latex' },
    };
    const hidden = hideTransaction(allergy).entry?.[0]?.resource as AllergyIntolerance;
    const bundle = unhideTransaction({ ...hidden, meta: { ...hidden.meta, versionId: '5' } });
    const shown = bundle.entry?.[0]?.resource as AllergyIntolerance;
    expect(bundle.entry?.[0]?.request).toEqual({
      method: 'PUT',
      url: 'AllergyIntolerance/a9',
      ifMatch: 'W/"5"',
    });
    expect(isHidden(shown)).toBe(false);
    expect(shown.meta?.tag).toEqual([{ system: 'x', code: 'y' }]);
    expect(shown.code).toEqual({ text: 'Latex' });
  });
});
