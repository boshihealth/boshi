import { HIDDEN_TAG, SEPARATE_TAG } from '@boshi/fhir-model';
import type { Bundle, CodeableConcept, Coding, Resource } from '@medplum/fhirtypes';
import {
  authorProvenance,
  planRecord,
  ProvenanceActivities,
  type Author,
  type ConvertOptions,
} from './common.ts';
import { newUuid } from './uuid.ts';

/** Resource types whose `status` has an entered-in-error code. */
const STATUS_TYPES = [
  'MedicationRequest',
  'MedicationStatement',
  'Immunization',
  'Procedure',
  'Observation',
  'VisionPrescription',
  'Encounter',
  'DocumentReference',
  'QuestionnaireResponse',
] as const;

const ENTERED_IN_ERROR = {
  Condition: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
  AllergyIntolerance: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
} as const;

/** Whether a record can be marked as entered in error (and so removed with its history kept). */
export function canMarkEnteredInError(resource: Resource): boolean {
  return (
    (STATUS_TYPES as readonly string[]).includes(resource.resourceType) ||
    resource.resourceType in ENTERED_IN_ERROR
  );
}

/**
 * A record marked "entered in error": the family says it should not be there. Records with a
 * status get status entered-in-error. Conditions and allergies have no such status; they get
 * verificationStatus entered-in-error and lose clinicalStatus, which FHIR forbids alongside it
 * (con-5, ait-2). Nothing is deleted, so Medplum keeps every earlier version.
 */
export function markEnteredInError<T extends Resource>(resource: T): T {
  if ((STATUS_TYPES as readonly string[]).includes(resource.resourceType)) {
    return { ...resource, status: 'entered-in-error' };
  }
  if (resource.resourceType === 'Condition' || resource.resourceType === 'AllergyIntolerance') {
    const verificationStatus: CodeableConcept = {
      coding: [
        {
          system: ENTERED_IN_ERROR[resource.resourceType],
          code: 'entered-in-error',
          display: 'Entered in Error',
        },
      ],
    };
    const marked = { ...resource, verificationStatus } as T & { clinicalStatus?: unknown };
    delete marked.clinicalStatus;
    return marked;
  }
  throw new Error(`${resource.resourceType} records can't be marked as entered in error.`);
}

/**
 * Removes records the family entered: one transaction marking each entered in error (only if
 * unchanged since it was read) and a Provenance saying who did it. Pass the form's saved
 * QuestionnaireResponse too, so a bot never turns it into records again. Pure: no I/O.
 */
export function removalTransaction(
  records: Resource[],
  { author, now = new Date().toISOString(), newId = newUuid }: ConvertOptions & { author: Author },
): Bundle {
  const planned = records.map((r) =>
    planRecord(markEnteredInError(r), { existing: { records } }, newId),
  );
  const provenance = authorProvenance(
    planned.map(({ reference }) => ({ reference })),
    author,
    now,
    ProvenanceActivities.nullify,
  );
  return {
    resourceType: 'Bundle',
    type: 'transaction',
    entry: [...planned.map((p) => p.entry), planRecord(provenance, {}, newId).entry],
  };
}

type Tag = typeof HIDDEN_TAG | typeof SEPARATE_TAG;

const isTag = (tag: Tag) => (t: Coding) => t.system === tag.system && t.code === tag.code;

const hasTag = (resource: Resource, tag: Tag) => resource.meta?.tag?.some(isTag(tag)) ?? false;

/** Puts one of the family's own marks on records, or takes it off, leaving their content alone. */
function tagTransaction(records: Resource[], tag: Tag, on: boolean): Bundle {
  const entry = records.map((record) => {
    const others = (record.meta?.tag ?? []).filter((t) => !isTag(tag)(t));
    return planRecord(
      { ...record, meta: { ...record.meta, tag: on ? [...others, tag] : others } },
      { existing: { records: [record] } },
      newUuid,
    ).entry;
  });
  return { resourceType: 'Bundle', type: 'transaction', entry };
}

/** Whether the family has hidden a record from the summary. */
export const isHidden = (resource: Resource): boolean => hasTag(resource, HIDDEN_TAG);

/**
 * Hides records from the summary: tags them, leaving what their source sent as it was (a later
 * sync of the same record keeps its content authoritative). Pure: no I/O.
 */
export const hideTransaction = (...records: Resource[]): Bundle =>
  tagTransaction(records, HIDDEN_TAG, true);

/** Shows hidden records in the summary again: removes the tag hiding them. Pure: no I/O. */
export const unhideTransaction = (...records: Resource[]): Bundle =>
  tagTransaction(records, HIDDEN_TAG, false);

/** Whether the family said a record isn't the same as a look-alike from another source. */
export const isKeptSeparate = (resource: Resource): boolean => hasTag(resource, SEPARATE_TAG);

/** Lists a record on its own, or lets it be matched with other sources' again. Pure: no I/O. */
export const separateTransaction = (record: Resource, separate: boolean): Bundle =>
  tagTransaction([record], SEPARATE_TAG, separate);
