import { CodeSystems, formQuestionnaireUrl } from '@boshi/fhir-model';
import type {
  Bundle,
  Patient,
  Procedure,
  Questionnaire,
  QuestionnaireResponse,
  Reference,
} from '@medplum/fhirtypes';
import {
  answersByLinkId,
  asEdit,
  asPersonReference,
  checkDate,
  checkResponse,
  checkText,
  compact,
  completedResponse,
  dateOnly,
  existingOf,
  formTransaction,
  manualMeta,
  requiredString,
  ResponseItems,
  type Author,
  type ConvertOptions,
} from './common.ts';

/** The procedure form: a surgery or procedure that was done, when, and by whom or where. */
export const procedureQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('procedure'),
  name: 'Procedure',
  title: 'Procedure',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'procedure' }],
  item: [
    { linkId: 'name', text: 'Procedure', type: 'string', required: true },
    { linkId: 'date', text: 'Date', type: 'date', required: true },
    { linkId: 'performer', text: 'Doctor or place', type: 'string' },
    { linkId: 'notes', text: 'Notes', type: 'text' },
  ],
};

export interface ProcedureInput {
  name: string;
  /** YYYY-MM-DD. */
  date: string;
  performer: string;
  notes: string;
}

export const emptyProcedure = (): ProcedureInput => ({
  name: '',
  date: '',
  performer: '',
  notes: '',
});

/** The form filled in from a saved procedure, for editing it. */
export function procedureInput(procedure: Procedure): ProcedureInput {
  return {
    name: procedure.code?.text ?? procedure.code?.coding?.find((c) => c.display)?.display ?? '',
    date: dateOnly(procedure.performedDateTime ?? procedure.performedPeriod?.start),
    performer: procedure.performer?.[0]?.actor.display ?? '',
    notes: procedure.note?.map((n) => n.text).join('\n') ?? '',
  };
}

export interface ProcedureErrors {
  name?: string;
  date?: string;
  performer?: string;
  notes?: string;
}

export function validateProcedure(input: ProcedureInput, today = new Date()): ProcedureErrors {
  return compact({
    name: checkText(input.name, { required: true, missing: 'Add what was done.' }),
    // US Core needs a date for a completed procedure.
    date: checkDate(input.date, { required: true, missing: 'Add the date it was done.', today }),
    performer: checkText(input.performer, { required: false, missing: '' }),
    notes: checkText(input.notes, { required: false, missing: '', max: 2000 }),
  });
}

export function buildProcedureResponse(
  input: ProcedureInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const items = new ResponseItems()
    .string('name', input.name)
    .date('date', input.date)
    .string('performer', input.performer)
    .string('notes', input.notes);
  return completedResponse(procedureQuestionnaire, items.items, subject, authored, author);
}

/**
 * Turns a procedure response into a US Core Procedure, status completed, with the doctor or place
 * as the performer (by name only; linking to a Care Team record comes later). The name is text only
 * for now (SNOMED CT or CPT later). Pure: no I/O.
 */
export function procedureFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, procedureQuestionnaire);
  const answers = answersByLinkId(response.item);
  const name = requiredString(answers, 'name', 'procedure name');
  const date = answers.get('date')?.valueDate;
  if (!date) {
    throw new Error('The response has no date.');
  }
  const performer = answers.get('performer')?.valueString?.trim();
  const notes = answers.get('notes')?.valueString?.trim();
  const now = options.now ?? new Date().toISOString();
  const author = options.author ?? response.author;
  const recorder = author ? asPersonReference(author) : undefined;

  const procedure: Procedure = asEdit<Procedure>(
    {
      resourceType: 'Procedure',
      meta: manualMeta(),
      status: 'completed',
      code: { text: name },
      subject: patient,
      performedDateTime: date,
      ...(recorder ? { recorder: recorder as Procedure['recorder'] } : {}),
      ...(performer ? { performer: [{ actor: { display: performer } }] } : {}),
      ...(notes ? { note: [{ text: notes }] } : {}),
    },
    existingOf<Procedure>(options, 'Procedure'),
  );
  return formTransaction(response, [procedure], { ...options, now });
}
