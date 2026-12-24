import {
  CLINICAL_NOTE_CATEGORY,
  CodeSystems,
  formQuestionnaireUrl,
  visitKindOf,
  VisitTypes,
  type VisitKind,
} from '@boshi/fhir-model';
import type {
  Bundle,
  BundleEntry,
  DocumentReference,
  Encounter,
  Patient,
  Practitioner,
  Procedure,
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem,
  Reference,
  Resource,
} from '@medplum/fhirtypes';
import {
  answersByLinkId,
  asEdit,
  asPersonReference,
  authorProvenance,
  checkDate,
  checkResponse,
  checkText,
  compact,
  completedResponse,
  dateOnly,
  existingOf,
  manualMeta,
  planRecord,
  planResponse,
  ProvenanceActivities,
  ResponseItems,
  type Author,
  type ConvertOptions,
} from './common.ts';
import { markEnteredInError } from './remove.ts';
import { newUuid } from './uuid.ts';

/*
 * The medical, dental and therapy visit forms (PRD, "Resources per v1 feature"):
 * - every visit is an Encounter (status finished, class ambulatory) typed with a Boshi visit-type
 *   code, with the doctor, dentist or therapist as its participant (a medical visit also keeps
 *   its reason, as `reasonCode` text);
 * - a dental visit adds one Procedure per thing done (cleaning, X-rays, …), linked to the visit;
 * - notes, when typed, become a DocumentReference (LOINC Progress, Dentistry, Psychology or
 *   Psychiatry Note)
 *   holding the text as a text/plain attachment, linked to the visit.
 * Editing updates the same records (a dropped procedure or emptied note is marked entered in
 * error, never deleted); the QuestionnaireResponse and a Provenance are kept as with every form.
 */

/** Things often done at a dental visit, offered as one-tap choices. Anything else can be typed. */
export const DentalProcedures = [
  'Checkup',
  'Cleaning',
  'X-rays',
  'Fluoride',
  'Filling',
  'Sealants',
] as const;

/** The kinds a therapy visit can be: talk therapy or counseling, or a psychiatrist. */
export const TherapyKinds = ['therapy', 'psychiatry'] as const;
export type TherapyKind = (typeof TherapyKinds)[number];

const visitTypeCoding = (kind: VisitKind) => ({
  system: CodeSystems.visitType,
  code: VisitTypes[kind].code,
  display: VisitTypes[kind].display,
});

const providerItems = (text: string): QuestionnaireItem[] => [
  { linkId: 'provider', text, type: 'string' },
  {
    linkId: 'provider-reference',
    text: 'Provider on the care team',
    type: 'reference',
    readOnly: true,
  },
];

/** The dental visit form: when, with whom, what was done, and notes. Only the date is required. */
export const dentalVisitQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('dental-visit'),
  name: 'DentalVisit',
  title: 'Dental visit',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'dental-visit' }],
  item: [
    { linkId: 'date', text: 'Date of the visit', type: 'date', required: true },
    ...providerItems('Dentist or clinic'),
    {
      linkId: 'done',
      text: 'What was done',
      type: 'open-choice',
      repeats: true,
      answerOption: DentalProcedures.map((p) => ({ valueString: p })),
    },
    { linkId: 'notes', text: 'Notes', type: 'text' },
  ],
};

/** The medical visit form: a doctor's visit, when, with whom, why, and notes. Only the date is required. */
export const medicalVisitQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('medical-visit'),
  name: 'MedicalVisit',
  title: 'Doctor visit',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'medical-visit' }],
  item: [
    { linkId: 'date', text: 'Date of the visit', type: 'date', required: true },
    ...providerItems('Doctor or clinic'),
    { linkId: 'reason', text: 'Reason for the visit', type: 'string' },
    { linkId: 'notes', text: 'Notes', type: 'text' },
  ],
};

/** The therapy visit form (therapy, counseling or psychiatry). Only the date is required. */
export const therapyVisitQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: formQuestionnaireUrl('therapy-visit'),
  name: 'TherapyVisit',
  title: 'Therapy visit',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'therapy-visit' }],
  item: [
    { linkId: 'date', text: 'Date of the visit', type: 'date', required: true },
    {
      linkId: 'kind',
      text: 'Kind of visit',
      type: 'choice',
      required: true,
      answerOption: TherapyKinds.map((k) => ({ valueCoding: visitTypeCoding(k) })),
    },
    ...providerItems('Therapist or clinic'),
    { linkId: 'notes', text: 'Notes', type: 'text' },
  ],
};

/** Who the visit was with: a name as typed, and the care-team provider it is, if picked. */
export interface VisitProviderInput {
  provider: string;
  /** e.g. "Practitioner/123" when the name is one of the member's providers; else empty. */
  providerReference: string;
}

export interface DentalVisitInput extends VisitProviderInput {
  /** YYYY-MM-DD. */
  date: string;
  /** Choices from DentalProcedures. */
  done: string[];
  /** Anything else done, typed; commas separate several. */
  other: string;
  notes: string;
}

export interface TherapyVisitInput extends VisitProviderInput {
  date: string;
  kind: TherapyKind;
  notes: string;
}

export interface MedicalVisitInput extends VisitProviderInput {
  date: string;
  /** Why they went, e.g. "Ear infection" or "Yearly checkup". */
  reason: string;
  notes: string;
}

export const emptyMedicalVisit = (): MedicalVisitInput => ({
  date: '',
  provider: '',
  providerReference: '',
  reason: '',
  notes: '',
});

export const emptyDentalVisit = (): DentalVisitInput => ({
  date: '',
  provider: '',
  providerReference: '',
  done: [],
  other: '',
  notes: '',
});

export const emptyTherapyVisit = (): TherapyVisitInput => ({
  date: '',
  kind: 'therapy',
  provider: '',
  providerReference: '',
  notes: '',
});

export interface VisitErrors {
  date?: string;
  provider?: string;
  other?: string;
  reason?: string;
  notes?: string;
}

const NOTES_MAX = 10000;

function validateVisitCommon(
  input: { date: string; provider: string; notes: string },
  today: Date,
): VisitErrors {
  return {
    date: checkDate(input.date, {
      required: true,
      missing: 'Add the date of the visit.',
      today,
    }),
    provider: checkText(input.provider, { required: false, missing: '' }),
    notes: checkText(input.notes, { required: false, missing: '', max: NOTES_MAX }),
  };
}

/** Only the date is needed; everything else is optional and never blocks saving. */
export function validateDentalVisit(input: DentalVisitInput, today = new Date()): VisitErrors {
  return compact({
    ...validateVisitCommon(input, today),
    other: checkText(input.other, { required: false, missing: '' }),
  });
}

export function validateMedicalVisit(input: MedicalVisitInput, today = new Date()): VisitErrors {
  return compact({
    ...validateVisitCommon(input, today),
    reason: checkText(input.reason, { required: false, missing: '' }),
  });
}

export function validateTherapyVisit(input: TherapyVisitInput, today = new Date()): VisitErrors {
  return compact(validateVisitCommon(input, today));
}

/** What was done, as separate names: the choices, then each typed one, without repeats. */
export function dentalProcedureNames(input: Pick<DentalVisitInput, 'done' | 'other'>): string[] {
  const typed = input.other.split(/[,;\n]/).map((t) => t.trim());
  const names: string[] = [];
  for (const name of [...input.done, ...typed]) {
    if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) {
      names.push(name);
    }
  }
  return names;
}

function providerResponseItems(input: VisitProviderInput): QuestionnaireResponseItem[] {
  const name = input.provider.trim();
  if (!name) {
    return [];
  }
  const items: QuestionnaireResponseItem[] = [
    { linkId: 'provider', answer: [{ valueString: name }] },
  ];
  if (input.providerReference.startsWith('Practitioner/')) {
    items.push({
      linkId: 'provider-reference',
      answer: [{ valueReference: { reference: input.providerReference, display: name } }],
    });
  }
  return items;
}

export function buildDentalVisitResponse(
  input: DentalVisitInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const done = dentalProcedureNames(input);
  const items = [
    ...new ResponseItems().date('date', input.date).items,
    ...providerResponseItems(input),
    ...(done.length > 0
      ? [{ linkId: 'done', answer: done.map((valueString) => ({ valueString })) }]
      : []),
    ...new ResponseItems().string('notes', input.notes).items,
  ];
  return completedResponse(dentalVisitQuestionnaire, items, subject, authored, author);
}

export function buildMedicalVisitResponse(
  input: MedicalVisitInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const items = [
    ...new ResponseItems().date('date', input.date).items,
    ...providerResponseItems(input),
    ...new ResponseItems().string('reason', input.reason).string('notes', input.notes).items,
  ];
  return completedResponse(medicalVisitQuestionnaire, items, subject, authored, author);
}

export function buildTherapyVisitResponse(
  input: TherapyVisitInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const items = [
    ...new ResponseItems().date('date', input.date).coding('kind', visitTypeCoding(input.kind))
      .items,
    ...providerResponseItems(input),
    ...new ResponseItems().string('notes', input.notes).items,
  ];
  return completedResponse(therapyVisitQuestionnaire, items, subject, authored, author);
}

// --- Reading saved visits ---

/** A visit as saved: its Encounter, the procedures done at it, and its notes, if any. */
export interface SavedVisit {
  encounter: Encounter;
  procedures: Procedure[];
  note?: DocumentReference | undefined;
}

/** Which kind of visit an Encounter is, if it is one the family logs (dental, therapy …). */
export function visitKind(encounter: Encounter): VisitKind | undefined {
  for (const type of encounter.type ?? []) {
    for (const coding of type.coding ?? []) {
      const kind = visitKindOf(coding);
      if (kind) {
        return kind;
      }
    }
  }
  return undefined;
}

/** UTF-8 text as base64, for an attachment's `data`. Works in browsers and Node. */
export function textToBase64(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** An attachment's base64 `data` as UTF-8 text. */
export function base64ToText(data: string): string {
  const binary = atob(data);
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

/** The text of a visit's notes (a text/plain attachment), or undefined if it has none. */
export function noteText(note: DocumentReference | undefined): string | undefined {
  const attachment = note?.content.find((c) =>
    c.attachment.contentType?.startsWith('text/plain'),
  )?.attachment;
  if (!attachment?.data) {
    return undefined;
  }
  try {
    return base64ToText(attachment.data).trim() || undefined;
  } catch {
    return undefined;
  }
}

const VISIT_NOTE_CODES: readonly string[] = Object.values(VisitTypes).map((t) => t.note.code);

/**
 * Whether a document is a visit's notes, typed in a visit form (it belongs to that visit, so it
 * is shown, changed and removed with the visit, not as a document of its own).
 */
export function isVisitNote(doc: DocumentReference): boolean {
  return (
    doc.meta?.source === manualMeta().source &&
    (doc.context?.encounter?.length ?? 0) > 0 &&
    (doc.type?.coding?.some(
      (c) => c.system === CodeSystems.loinc && VISIT_NOTE_CODES.includes(c.code ?? ''),
    ) ??
      false)
  );
}

/** The name and care-team reference of who the visit was with. */
function providerInput(encounter: Encounter): VisitProviderInput {
  const individual = encounter.participant?.find((p) => p.individual)?.individual;
  const reference = individual?.reference ?? '';
  return {
    provider: individual?.display ?? '',
    providerReference: reference.startsWith('Practitioner/') ? reference : '',
  };
}

const procedureName = (p: Procedure) =>
  p.code?.text ?? p.code?.coding?.find((c) => c.display)?.display ?? '';

/** The form filled in from a saved dental visit, for editing it. */
export function dentalVisitInput(visit: SavedVisit): DentalVisitInput {
  const names = visit.procedures
    .filter((p) => p.status !== 'entered-in-error')
    .map(procedureName)
    .filter(Boolean);
  const common = (n: string) => DentalProcedures.find((p) => p.toLowerCase() === n.toLowerCase());
  return {
    date: dateOnly(visit.encounter.period?.start),
    ...providerInput(visit.encounter),
    done: names.map(common).filter((n): n is (typeof DentalProcedures)[number] => !!n),
    other: names.filter((n) => !common(n)).join(', '),
    notes: noteText(visit.note) ?? '',
  };
}

/** The form filled in from a saved medical visit, for editing it. */
export function medicalVisitInput(visit: SavedVisit): MedicalVisitInput {
  return {
    date: dateOnly(visit.encounter.period?.start),
    ...providerInput(visit.encounter),
    reason: visit.encounter.reasonCode?.[0]?.text ?? '',
    notes: noteText(visit.note) ?? '',
  };
}

/** The form filled in from a saved therapy visit, for editing it. */
export function therapyVisitInput(visit: SavedVisit): TherapyVisitInput {
  return {
    date: dateOnly(visit.encounter.period?.start),
    kind: visitKind(visit.encounter) === 'psychiatry' ? 'psychiatry' : 'therapy',
    ...providerInput(visit.encounter),
    notes: noteText(visit.note) ?? '',
  };
}

// --- Conversion ---

interface VisitParts {
  response: QuestionnaireResponse;
  patient: Reference<Patient>;
  kind: VisitKind;
  date: string;
  provider?: { display: string; reference?: string | undefined } | undefined;
  procedures: string[];
  /** Why they went (medical visits). */
  reason?: string | undefined;
  notes?: string | undefined;
}

const PRIMARY_PERFORMER = {
  coding: [
    {
      system: 'http://terminology.hl7.org/CodeSystem/v3-ParticipationType',
      code: 'PPRF',
      display: 'primary performer',
    },
  ],
};

const AMBULATORY = {
  system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
  code: 'AMB',
  display: 'ambulatory',
};

/** The provider answers of a response: always the name; the record too when one was picked. */
function providerFromAnswers(answers: ReturnType<typeof answersByLinkId>): VisitParts['provider'] {
  const display = answers.get('provider')?.valueString?.trim();
  if (!display) {
    return undefined;
  }
  const reference = answers.get('provider-reference')?.valueReference?.reference;
  return reference?.startsWith('Practitioner/') ? { display, reference } : { display };
}

/**
 * The transaction for a visit: the response (linked to the visit), the Encounter, its procedures
 * and notes, any record the edit retires (marked entered in error), and a Provenance.
 */
function visitTransaction(parts: VisitParts, options: ConvertOptions): Bundle {
  const newId = options.newId ?? newUuid;
  const now = options.now ?? new Date().toISOString();
  const author = options.author ?? parts.response.author ?? parts.patient;
  const recorder = asPersonReference(author);
  const existingEncounter = existingOf<Encounter>(options, 'Encounter');
  const existingNote = existingOf<DocumentReference>(options, 'DocumentReference');
  const existingProcedures = (options.existing?.records ?? []).filter(
    (r): r is Procedure =>
      r.resourceType === 'Procedure' && !!r.id && r.status !== 'entered-in-error',
  );
  const providerRef: Reference<Practitioner> | undefined = parts.provider;
  const meta = manualMeta();
  const planned = planResponse(parts.response, options, newId);

  const encounter = asEdit<Encounter>(
    {
      resourceType: 'Encounter',
      meta,
      status: 'finished',
      class: AMBULATORY,
      type: [{ coding: [visitTypeCoding(parts.kind)], text: VisitTypes[parts.kind].display }],
      subject: parts.patient,
      period: { start: parts.date, end: parts.date },
      ...(parts.reason ? { reasonCode: [{ text: parts.reason }] } : {}),
      ...(providerRef
        ? { participant: [{ type: [PRIMARY_PERFORMER], individual: providerRef }] }
        : {}),
    },
    existingEncounter,
  );
  const encounterEntry = planRecord(encounter, options, newId);
  const encounterRef = { reference: encounterEntry.reference };

  // Each thing done keeps its record across edits (matched by name); dropped ones are retired.
  const unused = [...existingProcedures];
  const records: Resource[] = parts.procedures.map((name) => {
    const index = unused.findIndex((p) => procedureName(p).toLowerCase() === name.toLowerCase());
    const [match] = index === -1 ? [] : unused.splice(index, 1);
    return asEdit<Procedure>(
      {
        resourceType: 'Procedure',
        meta,
        status: 'completed',
        code: { text: name },
        subject: parts.patient,
        encounter: encounterRef,
        performedDateTime: parts.date,
        ...(recorder ? { recorder: recorder as Procedure['recorder'] } : {}),
        ...(providerRef ? { performer: [{ actor: providerRef }] } : {}),
      },
      match,
    );
  });
  records.push(...unused.map((p) => markEnteredInError(p)));

  const noteType = VisitTypes[parts.kind].note;
  if (parts.notes) {
    records.push(
      asEdit<DocumentReference>(
        {
          resourceType: 'DocumentReference',
          meta,
          status: 'current',
          type: {
            coding: [{ system: CodeSystems.loinc, code: noteType.code, display: noteType.display }],
            text: `${VisitTypes[parts.kind].display} notes`,
          },
          category: [{ coding: [CLINICAL_NOTE_CATEGORY] }],
          subject: parts.patient,
          // When the notes were first written down; an edit keeps that.
          date: existingNote?.date ?? now,
          author: [author],
          description: `${VisitTypes[parts.kind].display} notes`,
          content: [
            {
              attachment: {
                contentType: 'text/plain; charset=utf-8',
                data: textToBase64(parts.notes),
                title: 'Notes',
              },
            },
          ],
          context: { encounter: [encounterRef], period: { start: parts.date, end: parts.date } },
        },
        existingNote,
      ),
    );
  } else if (existingNote && existingNote.status !== 'entered-in-error') {
    records.push(markEnteredInError(existingNote));
  }

  const recordEntries = records.map((r) => planRecord(r, options, newId));
  const provenance = authorProvenance(
    [
      encounterRef,
      ...recordEntries.map(({ reference }) => ({ reference })),
      ...(planned.entry ? [planned.reference] : []),
    ],
    author,
    now,
    existingEncounter ? ProvenanceActivities.update : ProvenanceActivities.create,
    planned.reference,
  );
  const entry: BundleEntry[] = [];
  if (planned.entry) {
    entry.push({
      ...planned.entry,
      resource: { ...(planned.entry.resource as QuestionnaireResponse), encounter: encounterRef },
    });
  }
  entry.push(
    encounterEntry.entry,
    ...recordEntries.map((r) => r.entry),
    planRecord(provenance, {}, newId).entry,
  );
  return { resourceType: 'Bundle', type: 'transaction', entry };
}

function requiredDate(response: QuestionnaireResponse): string {
  const date = answersByLinkId(response.item).get('date')?.valueDate;
  if (!date) {
    throw new Error('The response has no visit date.');
  }
  return date;
}

/**
 * Turns a dental visit response into an Encounter, a Procedure per thing done, a Dentistry Note
 * (LOINC 28618-7) for the notes, and a Provenance. Pure: no I/O.
 */
export function dentalVisitFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, dentalVisitQuestionnaire);
  const answers = answersByLinkId(response.item);
  const done =
    response.item
      ?.find((i) => i.linkId === 'done')
      ?.answer?.map((a) => a.valueString?.trim() ?? a.valueCoding?.display ?? '')
      .filter(Boolean) ?? [];
  return visitTransaction(
    {
      response,
      patient,
      kind: 'dental',
      date: requiredDate(response),
      provider: providerFromAnswers(answers),
      procedures: dentalProcedureNames({ done, other: '' }),
      notes: answers.get('notes')?.valueString?.trim(),
    },
    options,
  );
}

/**
 * Turns a medical visit response into an Encounter (with its reason), a Progress note (LOINC
 * 11506-3) for the notes, and a Provenance. Pure: no I/O.
 */
export function medicalVisitFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, medicalVisitQuestionnaire);
  const answers = answersByLinkId(response.item);
  return visitTransaction(
    {
      response,
      patient,
      kind: 'medical',
      date: requiredDate(response),
      provider: providerFromAnswers(answers),
      procedures: [],
      reason: answers.get('reason')?.valueString?.trim(),
      notes: answers.get('notes')?.valueString?.trim(),
    },
    options,
  );
}

/**
 * Turns a therapy visit response into an Encounter, a Psychology Note (34792-2) or, for a
 * psychiatrist, a Psychiatry Note (28628-6) for the notes, and a Provenance. Pure: no I/O.
 */
export function therapyVisitFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  const patient = checkResponse(response, therapyVisitQuestionnaire);
  const answers = answersByLinkId(response.item);
  const kind =
    visitKindOf(answers.get('kind')?.valueCoding) === 'psychiatry' ? 'psychiatry' : 'therapy';
  return visitTransaction(
    {
      response,
      patient,
      kind,
      date: requiredDate(response),
      provider: providerFromAnswers(answers),
      procedures: [],
      notes: answers.get('notes')?.valueString?.trim(),
    },
    options,
  );
}
