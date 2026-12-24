import { sourceUri } from '@boshi/fhir-model';
import type {
  Bundle,
  BundleEntry,
  Coding,
  Patient,
  Provenance,
  Questionnaire,
  QuestionnaireResponse,
  QuestionnaireResponseItem,
  QuestionnaireResponseItemAnswer,
  Reference,
  Resource,
} from '@medplum/fhirtypes';
import { newUuid } from './uuid.ts';

/** Who can enter a form: a parent's login profile, or the member themself. */
export type Author = NonNullable<QuestionnaireResponse['author']>;

export interface ConvertOptions {
  /** Who entered it (the signed-in parent's profile). Defaults to the response's author, then subject. */
  author?: Author;
  /** When the records are written (an instant). Defaults to now. */
  now?: string;
  /** Makes the bundle's temporary ids; for tests. */
  newId?: () => string;
  /** Set when the form edits records already saved; see {@link ExistingRecords}. */
  existing?: ExistingRecords;
}

/**
 * The records an edit changes, as saved now. The conversion keeps their ids, so the save updates
 * them in place and Medplum keeps the earlier versions; it fails if they changed in the meantime.
 */
export interface ExistingRecords {
  records: Resource[];
  /** The saved QuestionnaireResponse they came from, if known: the edit becomes its next version. */
  responseId?: string;
}

/** The saved record of this type an edit changes, if any. */
export function existingOf<T extends Resource>(
  options: ConvertOptions,
  resourceType: T['resourceType'],
): T | undefined {
  return options.existing?.records.find((r): r is T => r.resourceType === resourceType && !!r.id);
}

/** A fresh record from a form, given the id of the record it replaces when editing. */
export function asEdit<T extends Resource>(record: T, existing: T | undefined): T {
  return existing?.id ? { ...record, id: existing.id } : record;
}

/** Today's date (YYYY-MM-DD) where the conversion runs, for an instant like `now`. */
export function localDate(instant: string | Date): string {
  const d = typeof instant === 'string' ? new Date(instant) : instant;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Whether an end date (YYYY-MM-DD) has been reached: no end date means still going on. */
export function hasEnded(end: string | undefined, today: string): boolean {
  return !!end && end.slice(0, 10) <= today;
}

/** A FHIR date or dateTime as the YYYY-MM-DD a date field shows; empty if absent. */
export const dateOnly = (value: string | undefined) =>
  value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '';

/** The data-absent-reason extension, for required elements the family left blank. */
export const unknownExtension = () => [
  { url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason', valueCode: 'unknown' },
];

/** `meta` for every record a form writes: manual entry. */
export const manualMeta = () => ({ source: sourceUri('manual') });

/** Every answer in a response, nested groups included, by linkId. */
export function answersByLinkId(items: QuestionnaireResponseItem[] | undefined) {
  const result = new Map<string, QuestionnaireResponseItemAnswer>();
  const walk = (list: QuestionnaireResponseItem[] | undefined) => {
    for (const item of list ?? []) {
      const first = item.answer?.[0];
      if (first) {
        result.set(item.linkId, first);
      }
      walk(item.item);
    }
  };
  walk(items);
  return result;
}

/** Builds response items, skipping empty answers. */
export class ResponseItems {
  readonly items: QuestionnaireResponseItem[] = [];

  string(linkId: string, value: string): this {
    const text = value.trim();
    if (text) {
      this.items.push({ linkId, answer: [{ valueString: text }] });
    }
    return this;
  }

  date(linkId: string, value: string): this {
    if (value) {
      this.items.push({ linkId, answer: [{ valueDate: value }] });
    }
    return this;
  }

  boolean(linkId: string, value: boolean | undefined): this {
    if (value !== undefined) {
      this.items.push({ linkId, answer: [{ valueBoolean: value }] });
    }
    return this;
  }

  coding(linkId: string, value: Coding | undefined): this {
    if (value) {
      this.items.push({ linkId, answer: [{ valueCoding: value }] });
    }
    return this;
  }
}

/** A completed QuestionnaireResponse for a form, as the app submits it. */
export function completedResponse(
  questionnaire: Questionnaire,
  item: QuestionnaireResponseItem[],
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  return {
    resourceType: 'QuestionnaireResponse',
    meta: manualMeta(),
    questionnaire: questionnaire.url,
    status: 'completed',
    subject,
    authored,
    ...(author ? { author } : {}),
    item,
  };
}

/** The answer option of a choice question with the given code. */
export function optionCoding(
  questionnaire: Questionnaire,
  linkId: string,
  code: string | undefined,
): Coding | undefined {
  return questionnaire.item
    ?.find((i) => i.linkId === linkId)
    ?.answerOption?.find((o) => o.valueCoding?.code === code)?.valueCoding;
}

/** Checks a response is for this form and about a member; returns the member. */
export function checkResponse(
  response: QuestionnaireResponse,
  questionnaire: Questionnaire,
): Reference<Patient> {
  if (response.questionnaire !== questionnaire.url) {
    throw new Error(
      `Not a ${questionnaire.name ?? 'form'} response: ${response.questionnaire ?? '(none)'}`,
    );
  }
  if (!response.subject?.reference?.startsWith('Patient/')) {
    throw new Error('The response has no Patient subject.');
  }
  return response.subject as Reference<Patient>;
}

/** A required text answer, or an error naming what is missing. */
export function requiredString(
  answers: Map<string, QuestionnaireResponseItemAnswer>,
  linkId: string,
  what: string,
): string {
  const value =
    answers.get(linkId)?.valueString?.trim() ?? answers.get(linkId)?.valueCoding?.display;
  if (!value) {
    throw new Error(`The response has no ${what}.`);
  }
  return value;
}

/** References a recorder field accepts (Practitioner, PractitionerRole, Patient, RelatedPerson). */
export function asPersonReference(author: Author): Author | undefined {
  const type = author.reference?.split('/')[0];
  return type && ['Practitioner', 'PractitionerRole', 'Patient', 'RelatedPerson'].includes(type)
    ? author
    : undefined;
}

const DATA_OPERATION = 'http://terminology.hl7.org/CodeSystem/v3-DataOperation';

/** What a Provenance says was done to its targets (HL7 v3 DataOperation). */
export const ProvenanceActivities = {
  create: { system: DATA_OPERATION, code: 'CREATE', display: 'create' },
  update: { system: DATA_OPERATION, code: 'UPDATE', display: 'revise' },
  nullify: { system: DATA_OPERATION, code: 'NULLIFY', display: 'nullify' },
} as const;

/** A Provenance naming who did something to some records, and when. */
export function authorProvenance(
  target: Reference[],
  who: Author,
  now: string,
  activity: (typeof ProvenanceActivities)[keyof typeof ProvenanceActivities],
  source?: Reference<QuestionnaireResponse>,
): Provenance {
  return {
    resourceType: 'Provenance',
    meta: manualMeta(),
    target,
    recorded: now,
    activity: { coding: [activity] },
    agent: [
      {
        type: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/provenance-participant-type',
              code: 'author',
              display: 'Author',
            },
          ],
        },
        who,
      },
    ],
    ...(source ? { entity: [{ role: 'source', what: source }] } : {}),
  };
}

/** One entry of a form's transaction, and how other entries refer to it. */
export interface PlannedEntry {
  entry: BundleEntry;
  reference: string;
}

/**
 * Plans saving a record: a new one (no id) is created under a temporary urn:uuid; one with an id
 * updates that record in place, only if it is still the version the edit started from.
 */
export function planRecord(
  record: Resource,
  options: Pick<ConvertOptions, 'existing'>,
  newId: () => string,
): PlannedEntry {
  if (!record.id) {
    const fullUrl = `urn:uuid:${newId()}`;
    return {
      entry: { fullUrl, resource: record, request: { method: 'POST', url: record.resourceType } },
      reference: fullUrl,
    };
  }
  const reference = `${record.resourceType}/${record.id}`;
  const versionId = options.existing?.records.find(
    (r) => r.resourceType === record.resourceType && r.id === record.id,
  )?.meta?.versionId;
  return {
    entry: {
      resource: record,
      request: {
        method: 'PUT',
        url: reference,
        ...(versionId ? { ifMatch: `W/"${versionId}"` } : {}),
      },
    },
    reference,
  };
}

/**
 * Plans the form's QuestionnaireResponse: a saved one (as a bot receives it) is only referenced; an
 * edit stores it as the next version of the response the records came from; otherwise it is new.
 */
export function planResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions,
  newId: () => string,
): { entry?: BundleEntry; reference: Reference<QuestionnaireResponse> } {
  if (response.id) {
    return { reference: { reference: `QuestionnaireResponse/${response.id}` } };
  }
  const resource = { ...response, meta: { ...response.meta, ...manualMeta() } };
  const responseId = options.existing?.responseId;
  const planned = planRecord(responseId ? { ...resource, id: responseId } : resource, {}, newId);
  return { entry: planned.entry, reference: { reference: planned.reference } };
}

/**
 * Wraps a form's records in one FHIR transaction: the QuestionnaireResponse (if not saved yet; a
 * saved one, as a bot receives it, is referenced), the records, and a Provenance linking them to
 * the response with the parent as author. New records get temporary ids; records with an id (an
 * edit, see {@link ExistingRecords}) are updated in place, and the Provenance says so.
 */
export function formTransaction(
  response: QuestionnaireResponse,
  records: Resource[],
  options: ConvertOptions,
): Bundle {
  const newId = options.newId ?? newUuid;
  const now = options.now ?? new Date().toISOString();
  const planned = planResponse(response, options, newId);
  const recordEntries = records.map((record) => planRecord(record, options, newId));
  const author = options.author ?? response.author ?? (response.subject as Author);
  const editing = records.some((r) => r.id);

  const provenance = authorProvenance(
    [
      ...recordEntries.map(({ reference }) => ({ reference })),
      ...(planned.entry ? [planned.reference] : []),
    ],
    author,
    now,
    editing ? ProvenanceActivities.update : ProvenanceActivities.create,
    planned.reference,
  );
  return {
    resourceType: 'Bundle',
    type: 'transaction',
    entry: [
      ...(planned.entry ? [planned.entry] : []),
      ...recordEntries.map((r) => r.entry),
      planRecord(provenance, {}, newId).entry,
    ],
  };
}

/** A date typed into a form: required or optional, never in the future. Messages are for parents. */
export function checkDate(
  value: string,
  {
    required,
    missing,
    today = new Date(),
    future = false,
  }: { required: boolean; missing: string; today?: Date; future?: boolean },
): string | undefined {
  if (!value) {
    return required ? missing : undefined;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    return 'Enter a real date, like 03/14/2025.';
  }
  return !future && value > localDate(today) ? 'The date cannot be in the future.' : undefined;
}

/**
 * A start date and an end date: both optional, the end never before the start. No end date means
 * it is still going on. Returns the problem with each, in plain words.
 */
export function checkDates(
  start: string,
  end: string,
  { today = new Date(), futureEnd = false }: { today?: Date; futureEnd?: boolean } = {},
): { start?: string; end?: string } {
  const startError = checkDate(start, { required: false, missing: '', today });
  const endError =
    checkDate(end, { required: false, missing: '', today, future: futureEnd }) ??
    (start && end && !startError && end < start
      ? "The end date can't be before the start date."
      : undefined);
  return compact({ start: startError, end: endError });
}

/** "Add the name …" when a required text field is blank; too-long text gets a gentle limit. */
export function checkText(
  value: string,
  { required, missing, max = 200 }: { required: boolean; missing: string; max?: number },
): string | undefined {
  const text = value.trim();
  if (!text) {
    return required ? missing : undefined;
  }
  return text.length > max ? `Keep this under ${String(max)} characters.` : undefined;
}

/** Drops undefined values, so an errors object is empty when the form can be saved. */
export function compact<T extends object>(errors: T): T {
  return Object.fromEntries(Object.entries(errors).filter(([, v]) => v !== undefined)) as T;
}
