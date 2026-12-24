import {
  BLOOD_TYPE_CODE,
  BloodTypes,
  CodeSystems,
  formQuestionnaireUrl,
  SNOMED_SYSTEM,
} from '@boshi/fhir-model';
import type {
  Bundle,
  Observation,
  Patient,
  Questionnaire,
  QuestionnaireResponse,
  Reference,
} from '@medplum/fhirtypes';
import {
  answersByLinkId,
  asEdit,
  checkDate,
  checkResponse,
  compact,
  completedResponse,
  dateOnly,
  existingOf,
  formTransaction,
  manualMeta,
  ResponseItems,
  type Author,
  type ConvertOptions,
} from './common.ts';

export type BloodTypeLabel = (typeof BloodTypes)[number]['label'];

/** The blood type form: one of the eight ABO and Rh(D) types, and when it was tested. */
export const bloodTypeQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('blood-type'),
  name: 'BloodType',
  title: 'Blood type',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'blood-type' }],
  item: [
    {
      linkId: 'blood-type',
      text: 'Blood type',
      type: 'choice',
      required: true,
      code: [BLOOD_TYPE_CODE],
      answerOption: BloodTypes.map((t) => ({
        valueCoding: { system: SNOMED_SYSTEM, code: t.snomed, display: t.snomedDisplay },
      })),
    },
    { linkId: 'date', text: 'Date tested', type: 'date' },
  ],
};

export interface BloodTypeInput {
  /** Empty until chosen. */
  type: BloodTypeLabel | '';
  /** YYYY-MM-DD, or empty. */
  date: string;
}

export const emptyBloodType = (): BloodTypeInput => ({ type: '', date: '' });

/** The form filled in from a saved blood type, for correcting it. */
export function bloodTypeInput(observation: Observation): BloodTypeInput {
  const type = BloodTypes.find((t) =>
    observation.valueCodeableConcept?.coding?.some(
      (c) =>
        (c.system === SNOMED_SYSTEM && c.code === t.snomed) ||
        (c.system === CodeSystems.loinc && c.code === t.loinc),
    ),
  );
  return { type: type?.label ?? '', date: dateOnly(observation.effectiveDateTime) };
}

export interface BloodTypeErrors {
  type?: string;
  date?: string;
}

export function validateBloodType(input: BloodTypeInput, today = new Date()): BloodTypeErrors {
  return compact({
    type: input.type ? undefined : 'Choose a blood type.',
    date: checkDate(input.date, { required: false, missing: '', today }),
  });
}

export function buildBloodTypeResponse(
  input: BloodTypeInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const type = BloodTypes.find((t) => t.label === input.type);
  const items = new ResponseItems()
    .coding(
      'blood-type',
      type ? { system: SNOMED_SYSTEM, code: type.snomed, display: type.snomedDisplay } : undefined,
    )
    .date('date', input.date);
  return completedResponse(bloodTypeQuestionnaire, items.items, subject, authored, author);
}

/**
 * Turns a blood type response into a US Core Laboratory Result Observation: LOINC 882-1 (ABO and
 * Rh group), valued with the SNOMED CT finding US Core recommends plus the matching LOINC answer.
 * A new result adds an Observation and the app shows the newest (by `issued`); correcting one
 * (an edit) updates it in place. Pure: no I/O.
 */
export function bloodTypeFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, bloodTypeQuestionnaire);
  const answers = answersByLinkId(response.item);
  const coding = answers.get('blood-type')?.valueCoding;
  const type = BloodTypes.find((t) => coding?.system === SNOMED_SYSTEM && t.snomed === coding.code);
  if (!type) {
    throw new Error('The response has no known blood type.');
  }
  const date = answers.get('date')?.valueDate;
  const now = options.now ?? new Date().toISOString();

  const observation: Observation = asEdit<Observation>(
    {
      resourceType: 'Observation',
      meta: manualMeta(),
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
      code: { coding: [BLOOD_TYPE_CODE], text: 'Blood type' },
      subject: patient,
      ...(date ? { effectiveDateTime: date } : {}),
      issued: now,
      valueCodeableConcept: {
        coding: [
          { system: SNOMED_SYSTEM, code: type.snomed, display: type.snomedDisplay },
          { system: CodeSystems.loinc, code: type.loinc, display: type.loincDisplay },
        ],
        text: type.label,
      },
    },
    existingOf<Observation>(options, 'Observation'),
  );
  return formTransaction(response, [observation], { ...options, now });
}
