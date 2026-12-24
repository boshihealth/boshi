import { CodeSystems, formQuestionnaireUrl } from '@boshi/fhir-model';
import type {
  Bundle,
  Condition,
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
  requiredString,
  ResponseItems,
  type Author,
  type ConvertOptions,
} from './common.ts';

const CLINICAL_SYSTEM = 'http://terminology.hl7.org/CodeSystem/condition-clinical';

/** The condition form: a health problem, when it started, and when it ended (if it has). */
export const conditionQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('condition'),
  name: 'Condition',
  title: 'Condition',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'condition' }],
  item: [
    { linkId: 'name', text: 'Condition', type: 'string', required: true },
    { linkId: 'start', text: 'Start date', type: 'date' },
    // No end date: still going on. An end date: resolved.
    { linkId: 'end', text: 'End date', type: 'date' },
    { linkId: 'notes', text: 'Notes', type: 'text' },
  ],
};

export interface ConditionInput {
  name: string;
  /** YYYY-MM-DD, or empty. */
  start: string;
  /** YYYY-MM-DD, or empty while it is still going on. */
  end: string;
  notes: string;
}

export const emptyCondition = (): ConditionInput => ({
  name: '',
  start: '',
  end: '',
  notes: '',
});

/** The form filled in from a saved condition, for editing it. */
export function conditionInput(condition: Condition): ConditionInput {
  return {
    name: condition.code?.text ?? condition.code?.coding?.find((c) => c.display)?.display ?? '',
    start: dateOnly(condition.onsetDateTime ?? condition.onsetPeriod?.start),
    end: dateOnly(condition.abatementDateTime ?? condition.abatementPeriod?.end),
    notes: condition.note?.map((n) => n.text).join('\n') ?? '',
  };
}

export interface ConditionErrors {
  name?: string;
  start?: string;
  end?: string;
  notes?: string;
}

export function validateCondition(input: ConditionInput, today = new Date()): ConditionErrors {
  return compact({
    name: checkText(input.name, { required: true, missing: 'Add the name of the condition.' }),
    ...checkDates(input.start, input.end, { today }),
    notes: checkText(input.notes, { required: false, missing: '', max: 2000 }),
  });
}

export function buildConditionResponse(
  input: ConditionInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const items = new ResponseItems()
    .string('name', input.name)
    .date('start', input.start)
    .date('end', input.end)
    .string('notes', input.notes);
  return completedResponse(conditionQuestionnaire, items.items, subject, authored, author);
}

/**
 * Turns a condition response into a US Core Condition (Problems and Health Concerns profile),
 * category problem-list-item. The name is text only for now (SNOMED CT or ICD-10-CM later).
 * verificationStatus is left out: the family reports it. The start date is the onset; an end date
 * is the abatement and makes the condition resolved. Pure: no I/O.
 */
export function conditionFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, conditionQuestionnaire);
  const answers = answersByLinkId(response.item);
  const name = requiredString(answers, 'name', 'condition name');
  const start = answers.get('start')?.valueDate;
  const end = answers.get('end')?.valueDate;
  const notes = answers.get('notes')?.valueString?.trim();
  const now = options.now ?? new Date().toISOString();
  const resolved = hasEnded(end, localDate(now));
  const existing = existingOf<Condition>(options, 'Condition');
  const author = options.author ?? response.author;
  const recorder = author ? asPersonReference(author) : undefined;

  const condition: Condition = asEdit<Condition>(
    {
      resourceType: 'Condition',
      meta: manualMeta(),
      clinicalStatus: {
        coding: [
          {
            system: CLINICAL_SYSTEM,
            code: resolved ? 'resolved' : 'active',
            display: resolved ? 'Resolved' : 'Active',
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
      code: { text: name },
      subject: patient,
      ...(start ? { onsetDateTime: start } : {}),
      ...(end ? { abatementDateTime: end } : {}),
      // When it was first written down; an edit keeps that.
      recordedDate: existing?.recordedDate ?? now,
      ...(recorder ? { recorder: recorder as Condition['recorder'] } : {}),
      ...(notes ? { note: [{ text: notes }] } : {}),
    },
    existing,
  );
  return formTransaction(response, [condition], { ...options, now });
}
