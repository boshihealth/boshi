import {
  ALLERGY_END_DATE_EXTENSION_URL,
  CodeSystems,
  formQuestionnaireUrl,
} from '@boshi/fhir-model';
import type {
  AllergyIntolerance,
  Bundle,
  Patient,
  Questionnaire,
  QuestionnaireResponse,
  Reference,
} from '@medplum/fhirtypes';
import {
  answersByLinkId,
  asEdit,
  asPersonReference,
  checkDates,
  checkResponse,
  checkText,
  compact,
  completedResponse,
  dateOnly,
  existingOf,
  formTransaction,
  hasEnded,
  localDate,
  manualMeta,
  optionCoding,
  requiredString,
  ResponseItems,
  unknownExtension,
  type Author,
  type ConvertOptions,
} from './common.ts';

/** FHIR's code system for how bad a reaction was. */
const SEVERITY_SYSTEM = 'http://hl7.org/fhir/reaction-event-severity';
export const Severities = ['mild', 'moderate', 'severe'] as const;
export type Severity = (typeof Severities)[number];

/** The allergy form: what it is, what happens, how bad, and when it started and ended. */
export const allergyQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('allergy'),
  name: 'Allergy',
  title: 'Allergy',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'allergy' }],
  item: [
    { linkId: 'substance', text: 'Allergic to', type: 'string', required: true },
    { linkId: 'reaction', text: 'What happens', type: 'string' },
    {
      linkId: 'severity',
      text: 'How bad the reaction is',
      type: 'choice',
      answerOption: Severities.map((code) => ({
        valueCoding: {
          system: SEVERITY_SYSTEM,
          code,
          display: code.charAt(0).toUpperCase() + code.slice(1),
        },
      })),
    },
    { linkId: 'start', text: 'Start date', type: 'date' },
    // No end date: still allergic. An end date: outgrown or gone.
    { linkId: 'end', text: 'End date', type: 'date' },
  ],
};

export interface AllergyInput {
  substance: string;
  reaction: string;
  /** Empty when not known. */
  severity: Severity | '';
  /** YYYY-MM-DD, or empty. */
  start: string;
  /** YYYY-MM-DD, or empty while still allergic. */
  end: string;
}

export const emptyAllergy = (): AllergyInput => ({
  substance: '',
  reaction: '',
  severity: '',
  start: '',
  end: '',
});

/** The form filled in from a saved allergy, for editing it. */
export function allergyInput(allergy: AllergyIntolerance): AllergyInput {
  const reaction = allergy.reaction?.[0];
  return {
    substance: allergy.code?.text ?? allergy.code?.coding?.find((c) => c.display)?.display ?? '',
    reaction: reaction?.manifestation.find((m) => m.text)?.text ?? '',
    severity: reaction?.severity ?? '',
    start: dateOnly(allergy.onsetDateTime),
    end: dateOnly(allergyEndDate(allergy)),
  };
}

/** When an allergy ended, from Boshi's end date extension. */
export function allergyEndDate(allergy: AllergyIntolerance): string | undefined {
  return allergy.extension?.find((e) => e.url === ALLERGY_END_DATE_EXTENSION_URL)?.valueDate;
}

export interface AllergyErrors {
  substance?: string;
  reaction?: string;
  start?: string;
  end?: string;
}

export function validateAllergy(input: AllergyInput, today = new Date()): AllergyErrors {
  return compact({
    substance: checkText(input.substance, {
      required: true,
      missing: 'Add what they are allergic to.',
    }),
    reaction: checkText(input.reaction, { required: false, missing: '' }),
    ...checkDates(input.start, input.end, { today }),
  });
}

export function buildAllergyResponse(
  input: AllergyInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const items = new ResponseItems()
    .string('substance', input.substance)
    .string('reaction', input.reaction)
    .coding('severity', optionCoding(allergyQuestionnaire, 'severity', input.severity || undefined))
    .date('start', input.start)
    .date('end', input.end);
  return completedResponse(allergyQuestionnaire, items.items, subject, authored, author);
}

/**
 * Turns an allergy response into a US Core AllergyIntolerance. The substance and reaction are text
 * (coding them needs a terminology search the app does not have yet). verificationStatus is left
 * out: the family reports it, and "confirmed" would claim a clinician checked. An end date makes
 * it inactive ("no longer at risk"; resolved would claim it was re-tested) and is kept in Boshi's
 * end date extension, as R4 has no abatement for allergies. FHIR keeps severity on a reaction, so
 * a severity without a described reaction gets a reaction whose manifestation is marked unknown.
 * Pure: no I/O.
 */
export function allergyFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, allergyQuestionnaire);
  const answers = answersByLinkId(response.item);
  const substance = requiredString(answers, 'substance', 'substance');
  const reaction = answers.get('reaction')?.valueString?.trim();
  const severityCode = answers.get('severity')?.valueCoding?.code;
  const severity = Severities.find((s) => s === severityCode);
  const start = answers.get('start')?.valueDate;
  const end = answers.get('end')?.valueDate;
  const now = options.now ?? new Date().toISOString();
  const active = !hasEnded(end, localDate(now));
  const author = options.author ?? response.author;
  const recorder = author ? asPersonReference(author) : undefined;
  const existing = existingOf<AllergyIntolerance>(options, 'AllergyIntolerance');

  const allergy: AllergyIntolerance = asEdit<AllergyIntolerance>(
    {
      resourceType: 'AllergyIntolerance',
      meta: manualMeta(),
      ...(end ? { extension: [{ url: ALLERGY_END_DATE_EXTENSION_URL, valueDate: end }] } : {}),
      clinicalStatus: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
            code: active ? 'active' : 'inactive',
            display: active ? 'Active' : 'Inactive',
          },
        ],
      },
      code: { text: substance },
      patient,
      ...(start ? { onsetDateTime: start } : {}),
      // When it was first written down; an edit keeps that.
      recordedDate: existing?.recordedDate ?? now,
      ...(recorder ? { recorder: recorder as AllergyIntolerance['recorder'] } : {}),
      ...(reaction || severity
        ? {
            reaction: [
              {
                manifestation: [reaction ? { text: reaction } : { extension: unknownExtension() }],
                ...(severity ? { severity } : {}),
              },
            ],
          }
        : {}),
    },
    existing,
  );
  return formTransaction(response, [allergy], { ...options, now });
}
