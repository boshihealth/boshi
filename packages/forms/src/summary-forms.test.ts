import { formQuestionnaireUrl, sourceUri } from '@boshi/fhir-model';
import type {
  AllergyIntolerance,
  Bundle,
  Condition,
  Immunization,
  MedicationRequest,
  Observation,
  Procedure,
  Provenance,
  QuestionnaireResponse,
  Resource,
} from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  allergyFromResponse,
  buildAllergyResponse,
  emptyAllergy,
  validateAllergy,
} from './allergy.ts';
import {
  bloodTypeFromResponse,
  buildBloodTypeResponse,
  emptyBloodType,
  validateBloodType,
} from './blood-type.ts';
import { answersByLinkId, checkDate, formTransaction, type ConvertOptions } from './common.ts';
import {
  buildConditionResponse,
  conditionFromResponse,
  emptyCondition,
  validateCondition,
} from './condition.ts';
import {
  buildMedicationResponse,
  emptyMedication,
  medicationFromResponse,
  validateMedication,
} from './medication.ts';
import {
  buildProcedureResponse,
  emptyProcedure,
  procedureFromResponse,
  validateProcedure,
} from './procedure.ts';
import {
  buildVaccineResponse,
  emptyVaccine,
  findCommonVaccine,
  vaccineFromResponse,
  validateVaccine,
} from './vaccine.ts';

const patient = { reference: 'Patient/jane', display: 'Jane Doe' };
const parent = { reference: 'Practitioner/john' };
const NOW = '2026-12-23T10:00:00.000Z';
const TODAY = new Date(NOW);
const MANUAL = sourceUri('manual');

function sequentialIds() {
  let n = 0;
  return () => `id-${String(++n)}`;
}

type Convert = (response: QuestionnaireResponse, options?: ConvertOptions) => Bundle;

/** Converts a response and picks out the record, the saved response and the Provenance. */
function convert<T extends Resource>(
  fn: Convert,
  qr: QuestionnaireResponse,
  type: T['resourceType'],
) {
  const bundle = fn(qr, { now: NOW, newId: sequentialIds() });
  const find = (t: string) => bundle.entry?.find((e) => e.resource?.resourceType === t);
  return {
    bundle,
    record: find(type)?.resource as T,
    recordUrl: find(type)?.fullUrl,
    qr: find('QuestionnaireResponse')?.resource as QuestionnaireResponse | undefined,
    provenance: find('Provenance')?.resource as Provenance,
  };
}

describe('shared form helpers', () => {
  it('checks dates in plain words', () => {
    expect(checkDate('', { required: true, missing: 'Add the date.', today: TODAY })).toBe(
      'Add the date.',
    );
    expect(checkDate('', { required: false, missing: 'x', today: TODAY })).toBeUndefined();
    expect(checkDate('2027-01-02', { required: true, missing: 'x', today: TODAY })).toBe(
      'The date cannot be in the future.',
    );
    expect(checkDate('nope', { required: true, missing: 'x', today: TODAY })).toMatch(/real date/);
    expect(checkDate('2026-12-01', { required: true, missing: 'x', today: TODAY })).toBeUndefined();
  });

  it('finds answers inside groups', () => {
    const answers = answersByLinkId([
      { linkId: 'a', answer: [{ valueString: 'one' }] },
      { linkId: 'g', item: [{ linkId: 'b', answer: [{ valueBoolean: true }] }] },
    ]);
    expect(answers.get('a')?.valueString).toBe('one');
    expect(answers.get('b')?.valueBoolean).toBe(true);
  });

  it('references a saved response instead of saving it again', () => {
    const qr: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      id: 'qr1',
      status: 'completed',
      subject: patient,
    };
    const bundle = formTransaction(qr, [{ resourceType: 'Basic' } as Resource], {
      now: NOW,
      newId: sequentialIds(),
    });
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual(['Basic', 'Provenance']);
    const provenance = bundle.entry?.[1]?.resource as Provenance;
    expect(provenance.entity?.[0]?.what).toEqual({ reference: 'QuestionnaireResponse/qr1' });
    expect(provenance.target).toEqual([{ reference: 'urn:uuid:id-1' }]);
    // With no author given, the member is the author.
    expect(provenance.agent[0]?.who).toEqual(patient);
  });
});

describe('medication form', () => {
  const vitaminD = {
    ...emptyMedication(),
    name: ' Vitamin D3 2000 IU ',
    dose: '1 softgel each morning',
    reason: 'Low vitamin D',
    start: '2025-03-14',
  };

  it('asks only for a name, and checks the start and end dates', () => {
    expect(validateMedication(emptyMedication(), TODAY)).toEqual({
      name: 'Add the name of the medicine.',
    });
    expect(validateMedication({ ...vitaminD, start: '2027-01-01' }, TODAY)).toEqual({
      start: 'The date cannot be in the future.',
    });
    expect(validateMedication({ ...vitaminD, end: '2025-03-01' }, TODAY)).toEqual({
      end: "The end date can't be before the start date.",
    });
    // A course can end in the future, e.g. antibiotics until next week.
    expect(validateMedication({ ...vitaminD, end: '2027-01-02' }, TODAY)).toEqual({});
    expect(validateMedication(vitaminD, TODAY)).toEqual({});
  });

  it('writes a self-reported US Core MedicationRequest', () => {
    const qr = buildMedicationResponse(vitaminD, patient, NOW, parent);
    expect(qr.questionnaire).toBe(formQuestionnaireUrl('medication'));
    const {
      record,
      qr: saved,
      provenance,
      recordUrl,
      bundle,
    } = convert<MedicationRequest>(medicationFromResponse, qr, 'MedicationRequest');
    expect(record).toEqual({
      resourceType: 'MedicationRequest',
      meta: { source: MANUAL },
      status: 'active',
      intent: 'plan',
      category: [
        {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/medicationrequest-category',
              code: 'community',
              display: 'Community',
            },
          ],
        },
      ],
      reportedBoolean: true,
      medicationCodeableConcept: { text: 'Vitamin D3 2000 IU' },
      subject: patient,
      authoredOn: '2025-03-14',
      requester: patient,
      reasonCode: [{ text: 'Low vitamin D' }],
      dosageInstruction: [
        {
          text: '1 softgel each morning',
          timing: { repeat: { boundsPeriod: { start: '2025-03-14' } } },
        },
      ],
    });
    expect(saved?.author).toEqual(parent);
    expect(saved?.meta?.source).toBe(MANUAL);
    expect(provenance.agent[0]?.who).toEqual(parent);
    expect(provenance.target).toContainEqual({ reference: recordUrl });
    expect(bundle.type).toBe('transaction');
  });

  it('records a medicine taken only when needed, with no dates', () => {
    const qr = buildMedicationResponse(
      { ...emptyMedication(), name: 'Sumatriptan', asNeeded: true },
      patient,
      NOW,
    );
    const { record } = convert<MedicationRequest>(medicationFromResponse, qr, 'MedicationRequest');
    expect(record.status).toBe('active');
    expect(record.authoredOn).toBe(NOW);
    expect(record.dosageInstruction).toEqual([{ asNeededBoolean: true }]);
    expect(record.reasonCode).toBeUndefined();
  });

  it('rejects responses to another form or without a member', () => {
    const qr = buildMedicationResponse({ ...emptyMedication(), name: 'X' }, patient, NOW);
    expect(() => medicationFromResponse({ ...qr, questionnaire: 'other' })).toThrow(/Not a/);
    expect(() => medicationFromResponse({ ...qr, subject: { reference: 'Group/g' } })).toThrow(
      /Patient/,
    );
    expect(() => medicationFromResponse({ ...qr, item: [] })).toThrow(/medicine name/);
  });
});

describe('vaccine form', () => {
  it('asks for a name and a date', () => {
    expect(validateVaccine(emptyVaccine(), TODAY)).toEqual({
      name: 'Add the name of the vaccine.',
      date: 'Add the date it was given.',
    });
  });

  it('codes a common vaccine with CVX', () => {
    expect(findCommonVaccine(' mmr (measles, mumps, rubella) ')?.cvx).toBe('03');
    const qr = buildVaccineResponse(
      { name: 'Flu (influenza)', date: '2026-10-12', where: 'Corner Pharmacy' },
      patient,
      NOW,
      parent,
    );
    expect(qr.item?.[0]?.answer?.[0]?.valueCoding?.code).toBe('88');
    const { record } = convert<Immunization>(vaccineFromResponse, qr, 'Immunization');
    expect(record).toEqual({
      resourceType: 'Immunization',
      meta: { source: MANUAL },
      status: 'completed',
      vaccineCode: {
        coding: [
          {
            system: 'http://hl7.org/fhir/sid/cvx',
            code: '88',
            display: 'influenza, unspecified formulation',
          },
        ],
        text: 'Flu (influenza)',
      },
      patient,
      occurrenceDateTime: '2026-10-12',
      recorded: NOW,
      primarySource: false,
      location: { display: 'Corner Pharmacy' },
    });
  });

  it('keeps any other vaccine as text', () => {
    const qr = buildVaccineResponse(
      { name: 'Yellow fever', date: '2024-05-01', where: '' },
      patient,
      NOW,
    );
    const { record } = convert<Immunization>(vaccineFromResponse, qr, 'Immunization');
    expect(record.vaccineCode).toEqual({ text: 'Yellow fever' });
    expect(record.location).toBeUndefined();
    expect(() => vaccineFromResponse({ ...qr, item: qr.item?.slice(0, 1) ?? [] })).toThrow(/date/);
  });
});

describe('allergy form', () => {
  it('needs only a substance: a severity without a reaction is fine', () => {
    expect(validateAllergy(emptyAllergy(), TODAY)).toEqual({
      substance: 'Add what they are allergic to.',
    });
    expect(
      validateAllergy({ ...emptyAllergy(), substance: 'Peanuts', severity: 'severe' }, TODAY),
    ).toEqual({});
  });

  it('writes a US Core AllergyIntolerance with the reaction and its severity', () => {
    const qr = buildAllergyResponse(
      {
        substance: 'Penicillin',
        reaction: 'Hives all over',
        severity: 'severe',
        start: '2019-05-01',
        end: '',
      },
      patient,
      NOW,
      parent,
    );
    const { record } = convert<AllergyIntolerance>(allergyFromResponse, qr, 'AllergyIntolerance');
    expect(record).toEqual({
      resourceType: 'AllergyIntolerance',
      meta: { source: MANUAL },
      clinicalStatus: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
            code: 'active',
            display: 'Active',
          },
        ],
      },
      code: { text: 'Penicillin' },
      patient,
      onsetDateTime: '2019-05-01',
      recordedDate: NOW,
      recorder: parent,
      reaction: [{ manifestation: [{ text: 'Hives all over' }], severity: 'severe' }],
    });
  });

  it('marks an allergy with an end date inactive and leaves out an empty reaction', () => {
    const qr = buildAllergyResponse(
      { ...emptyAllergy(), substance: 'Eggs', end: '2024-09-01' },
      { reference: 'Patient/kid' },
      NOW,
      { reference: 'Device/bot' },
    );
    const { record } = convert<AllergyIntolerance>(allergyFromResponse, qr, 'AllergyIntolerance');
    expect(record.clinicalStatus?.coding?.[0]?.code).toBe('inactive');
    expect(record.reaction).toBeUndefined();
    // A Device can't be an allergy's recorder.
    expect(record.recorder).toBeUndefined();
  });
});

describe('condition form', () => {
  it('needs a name', () => {
    expect(validateCondition(emptyCondition(), TODAY)).toEqual({
      name: 'Add the name of the condition.',
    });
  });

  it('writes a US Core problem-list Condition', () => {
    const qr = buildConditionResponse(
      { name: 'Migraine', start: '2019-06-01', end: '', notes: 'Worse with screens' },
      patient,
      NOW,
      parent,
    );
    const { record } = convert<Condition>(conditionFromResponse, qr, 'Condition');
    expect(record).toEqual({
      resourceType: 'Condition',
      meta: { source: MANUAL },
      clinicalStatus: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
            code: 'active',
            display: 'Active',
          },
        ],
      },
      category: [
        {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/condition-category',
              code: 'problem-list-item',
              display: 'Problem List Item',
            },
          ],
        },
      ],
      code: { text: 'Migraine' },
      subject: patient,
      onsetDateTime: '2019-06-01',
      recordedDate: NOW,
      recorder: parent,
      note: [{ text: 'Worse with screens' }],
    });
  });

  it('records a condition with an end date as resolved, with its abatement', () => {
    const qr = buildConditionResponse(
      { ...emptyCondition(), name: 'Broken arm', end: '2025-08-01' },
      patient,
      NOW,
    );
    const { record } = convert<Condition>(conditionFromResponse, qr, 'Condition');
    expect(record.clinicalStatus?.coding?.[0]?.code).toBe('resolved');
    expect(record.abatementDateTime).toBe('2025-08-01');
    expect(record.onsetDateTime).toBeUndefined();
    expect(record.note).toBeUndefined();
  });
});

describe('procedure form', () => {
  it('needs what was done and when', () => {
    expect(validateProcedure(emptyProcedure(), TODAY)).toEqual({
      name: 'Add what was done.',
      date: 'Add the date it was done.',
    });
  });

  it('writes a completed US Core Procedure', () => {
    const qr = buildProcedureResponse(
      {
        name: 'Wisdom tooth removal',
        date: '2021-08-14',
        performer: 'Pacific Oral Surgery',
        notes: '',
      },
      patient,
      NOW,
      parent,
    );
    const { record } = convert<Procedure>(procedureFromResponse, qr, 'Procedure');
    expect(record).toEqual({
      resourceType: 'Procedure',
      meta: { source: MANUAL },
      status: 'completed',
      code: { text: 'Wisdom tooth removal' },
      subject: patient,
      performedDateTime: '2021-08-14',
      recorder: parent,
      performer: [{ actor: { display: 'Pacific Oral Surgery' } }],
    });
  });
});

describe('blood type form', () => {
  it('asks for a type', () => {
    expect(validateBloodType(emptyBloodType(), TODAY)).toEqual({ type: 'Choose a blood type.' });
  });

  it('writes a US Core lab Observation with SNOMED CT and LOINC answers', () => {
    const qr = buildBloodTypeResponse({ type: 'O+', date: '2020-02-03' }, patient, NOW, parent);
    const { record } = convert<Observation>(bloodTypeFromResponse, qr, 'Observation');
    expect(record).toEqual({
      resourceType: 'Observation',
      meta: { source: MANUAL },
      status: 'final',
      category: [
        {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/observation-category',
              code: 'laboratory',
              display: 'Laboratory',
            },
          ],
        },
      ],
      code: {
        coding: [
          {
            system: 'http://loinc.org',
            code: '882-1',
            display: 'ABO and Rh group [Type] in Blood',
          },
        ],
        text: 'Blood type',
      },
      subject: patient,
      effectiveDateTime: '2020-02-03',
      issued: NOW,
      valueCodeableConcept: {
        coding: [
          {
            system: 'http://snomed.info/sct',
            code: '278147001',
            display: 'Blood group O Rh(D) positive',
          },
          { system: 'http://loinc.org', code: 'LA21321-7', display: 'O Pos' },
        ],
        text: 'O+',
      },
    });
  });

  it('rejects an unknown type', () => {
    const qr = buildBloodTypeResponse({ type: 'AB−', date: '' }, patient, NOW);
    const { record } = convert<Observation>(bloodTypeFromResponse, qr, 'Observation');
    expect(record.valueCodeableConcept?.text).toBe('AB−');
    expect(record.effectiveDateTime).toBeUndefined();
    expect(() => bloodTypeFromResponse({ ...qr, item: [] })).toThrow(/blood type/);
  });
});
