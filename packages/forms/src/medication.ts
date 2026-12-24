import { CodeSystems, formQuestionnaireUrl } from '@boshi/fhir-model';
import type {
  Bundle,
  MedicationRequest,
  Patient,
  Questionnaire,
  QuestionnaireResponse,
  Reference,
} from '@medplum/fhirtypes';
import {
  answersByLinkId,
  asEdit,
  checkDates,
  dateOnly,
  existingOf,
  hasEnded,
  localDate,
  checkResponse,
  checkText,
  compact,
  completedResponse,
  formTransaction,
  manualMeta,
  requiredString,
  ResponseItems,
  type Author,
  type ConvertOptions,
} from './common.ts';

/** The medication form: a medicine the member takes, prescribed or over the counter. */
export const medicationQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('medication'),
  name: 'Medication',
  title: 'Medication',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'medication' }],
  item: [
    { linkId: 'name', text: 'Medicine name', type: 'string', required: true },
    { linkId: 'dose', text: 'Dose and how to take it', type: 'string' },
    { linkId: 'as-needed', text: 'Only taken when needed', type: 'boolean' },
    { linkId: 'reason', text: 'What it is for', type: 'string' },
    { linkId: 'start', text: 'Start date', type: 'date' },
    // No end date: still taking it. An end date may be ahead, e.g. the last day of a course.
    { linkId: 'end', text: 'End date', type: 'date' },
  ],
};

export interface MedicationInput {
  name: string;
  /** Free text, e.g. "1 tablet at bedtime". */
  dose: string;
  asNeeded: boolean;
  reason: string;
  /** YYYY-MM-DD, or empty. */
  start: string;
  /** YYYY-MM-DD, or empty while still taking it. */
  end: string;
}

export const emptyMedication = (): MedicationInput => ({
  name: '',
  dose: '',
  asNeeded: false,
  reason: '',
  start: '',
  end: '',
});

/** The form filled in from a saved medicine, for editing it. */
export function medicationInput(request: MedicationRequest): MedicationInput {
  const dosage = request.dosageInstruction?.[0];
  const bounds = dosage?.timing?.repeat?.boundsPeriod;
  return {
    name:
      request.medicationCodeableConcept?.text ??
      request.medicationCodeableConcept?.coding?.find((c) => c.display)?.display ??
      '',
    dose: dosage?.text ?? '',
    asNeeded: dosage?.asNeededBoolean === true,
    reason: request.reasonCode?.[0]?.text ?? '',
    start: dateOnly(bounds?.start),
    end: dateOnly(bounds?.end),
  };
}

export interface MedicationErrors {
  name?: string;
  dose?: string;
  reason?: string;
  start?: string;
  end?: string;
}

export function validateMedication(input: MedicationInput, today = new Date()): MedicationErrors {
  return compact({
    name: checkText(input.name, { required: true, missing: 'Add the name of the medicine.' }),
    dose: checkText(input.dose, { required: false, missing: '' }),
    reason: checkText(input.reason, { required: false, missing: '' }),
    ...checkDates(input.start, input.end, { today, futureEnd: true }),
  });
}

export function buildMedicationResponse(
  input: MedicationInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const items = new ResponseItems()
    .string('name', input.name)
    .string('dose', input.dose)
    .boolean('as-needed', input.asNeeded)
    .string('reason', input.reason)
    .date('start', input.start)
    .date('end', input.end);
  return completedResponse(medicationQuestionnaire, items.items, subject, authored, author);
}

/**
 * Turns a medication response into a US Core MedicationRequest, the way US Core records a medicine
 * the family reports: `reported` true and the member as `requester` (self-prescribed). The name is
 * text only for now; an RxNorm code can be added once the app can search RxNorm. Pure: no I/O.
 */
export function medicationFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, medicationQuestionnaire);
  const answers = answersByLinkId(response.item);
  const name = requiredString(answers, 'name', 'medicine name');
  const dose = answers.get('dose')?.valueString?.trim();
  const asNeeded = answers.get('as-needed')?.valueBoolean === true;
  const reason = answers.get('reason')?.valueString?.trim();
  const start = answers.get('start')?.valueDate;
  const end = answers.get('end')?.valueDate;
  const now = options.now ?? new Date().toISOString();
  const existing = existingOf<MedicationRequest>(options, 'MedicationRequest');

  const request: MedicationRequest = asEdit<MedicationRequest>(
    {
      resourceType: 'MedicationRequest',
      meta: manualMeta(),
      // Past the end date: the family stopped it (or the course ended); "stopped" covers both.
      status: hasEnded(end, localDate(now)) ? 'stopped' : 'active',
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
      medicationCodeableConcept: { text: name },
      subject: patient,
      // When it was started, if known; otherwise when the family first wrote it down.
      authoredOn: start ?? existing?.authoredOn ?? now,
      requester: patient,
      ...(reason ? { reasonCode: [{ text: reason }] } : {}),
      ...(dose || asNeeded || start || end
        ? {
            dosageInstruction: [
              {
                ...(dose ? { text: dose } : {}),
                // When they started and stopped taking it: the dosage's bounds.
                ...(start || end
                  ? {
                      timing: {
                        repeat: {
                          boundsPeriod: { ...(start ? { start } : {}), ...(end ? { end } : {}) },
                        },
                      },
                    }
                  : {}),
                ...(asNeeded ? { asNeededBoolean: true } : {}),
              },
            ],
          }
        : {}),
    },
    existing,
  );
  return formTransaction(response, [request], { ...options, now });
}
