import { CodeSystems, CommonVaccines, CVX_SYSTEM, formQuestionnaireUrl } from '@boshi/fhir-model';
import type {
  Bundle,
  Coding,
  Immunization,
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
  checkText,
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

const vaccineCoding = (v: (typeof CommonVaccines)[number]): Coding => ({
  system: CVX_SYSTEM,
  code: v.cvx,
  display: v.label,
});

/** The vaccine form. The name is open choice: pick a common vaccine (with its CVX code) or type one. */
export const vaccineQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('vaccine'),
  name: 'Vaccine',
  title: 'Vaccine',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'vaccine' }],
  item: [
    {
      linkId: 'vaccine',
      text: 'Vaccine',
      type: 'open-choice',
      required: true,
      answerOption: CommonVaccines.map((v) => ({ valueCoding: vaccineCoding(v) })),
    },
    { linkId: 'date', text: 'Date given', type: 'date', required: true },
    { linkId: 'where', text: 'Where it was given', type: 'string' },
  ],
};

export interface VaccineInput {
  /** A common vaccine's label, or any name typed in. */
  name: string;
  /** YYYY-MM-DD. */
  date: string;
  where: string;
}

export const emptyVaccine = (): VaccineInput => ({ name: '', date: '', where: '' });

/** The form filled in from a saved vaccine, for editing it. */
export function vaccineInput(immunization: Immunization): VaccineInput {
  return {
    name:
      immunization.vaccineCode.text ??
      immunization.vaccineCode.coding?.find((c) => c.display)?.display ??
      '',
    date: dateOnly(immunization.occurrenceDateTime),
    where: immunization.location?.display ?? '',
  };
}

export interface VaccineErrors {
  name?: string;
  date?: string;
  where?: string;
}

export function validateVaccine(input: VaccineInput, today = new Date()): VaccineErrors {
  return compact({
    name: checkText(input.name, { required: true, missing: 'Add the name of the vaccine.' }),
    date: checkDate(input.date, { required: true, missing: 'Add the date it was given.', today }),
    where: checkText(input.where, { required: false, missing: '' }),
  });
}

/** The common vaccine a typed name means, if any (ignoring case and spaces). */
export function findCommonVaccine(name: string) {
  const key = name.trim().toLowerCase();
  return CommonVaccines.find((v) => v.label.toLowerCase() === key);
}

export function buildVaccineResponse(
  input: VaccineInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const common = findCommonVaccine(input.name);
  const items = new ResponseItems();
  if (common) {
    items.coding('vaccine', vaccineCoding(common));
  } else {
    items.string('vaccine', input.name);
  }
  items.date('date', input.date).string('where', input.where);
  return completedResponse(vaccineQuestionnaire, items.items, subject, authored, author);
}

/**
 * Turns a vaccine response into a US Core Immunization. A common vaccine carries its CVX code
 * ("unspecified formulation" codes, meant for doses copied from a vaccination card); a typed name
 * is text only and will be flagged by the US Core check, which asks for CVX. `primarySource` is
 * false: the family reports it, not the clinic that gave it. Pure: no I/O.
 */
export function vaccineFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, vaccineQuestionnaire);
  const answers = answersByLinkId(response.item);
  const answer = answers.get('vaccine');
  const typed = answer?.valueString?.trim();
  const coding = answer?.valueCoding;
  const common = CommonVaccines.find((v) => coding?.system === CVX_SYSTEM && v.cvx === coding.code);
  if (!typed && !coding) {
    throw new Error('The response has no vaccine.');
  }
  const date = answers.get('date')?.valueDate;
  if (!date) {
    throw new Error('The response has no date.');
  }
  const where = answers.get('where')?.valueString?.trim();
  const now = options.now ?? new Date().toISOString();

  const existing = existingOf<Immunization>(options, 'Immunization');
  const immunization: Immunization = asEdit<Immunization>(
    {
      resourceType: 'Immunization',
      meta: manualMeta(),
      status: 'completed',
      vaccineCode: common
        ? {
            coding: [{ system: CVX_SYSTEM, code: common.cvx, display: common.cvxDisplay }],
            text: common.label,
          }
        : coding
          ? { coding: [coding], ...(coding.display ? { text: coding.display } : {}) }
          : { text: typed ?? '' },
      patient,
      occurrenceDateTime: date,
      // When it was first written down; an edit keeps that.
      recorded: existing?.recorded ?? now,
      primarySource: false,
      ...(where ? { location: { display: where } } : {}),
    },
    existing,
  );
  return formTransaction(response, [immunization], { ...options, now });
}
