import { HIDDEN_TAG } from '@boshi/fhir-model';
import type { Bundle, CodeableConcept, Resource } from '@medplum/fhirtypes';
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

/** Whether the family has hidden a record from the summary. */
export function isHidden(resource: Resource): boolean {
  return (
    resource.meta?.tag?.some((t) => t.system === HIDDEN_TAG.system && t.code === HIDDEN_TAG.code) ??
    false
  );
}

/**
 * Hides a record that came from a portal or a file: tags it, leaving what its source sent as it
 * was (a later sync of the same record keeps its content authoritative). Pure: no I/O.
 */
export function hideTransaction(record: Resource): Bundle {
  const tag = [
    ...(record.meta?.tag ?? []).filter((t) => t.system !== HIDDEN_TAG.system),
    HIDDEN_TAG,
  ];
  const planned = planRecord(
    { ...record, meta: { ...record.meta, tag } },
    { existing: { records: [record] } },
    newUuid,
  );
  return { resourceType: 'Bundle', type: 'transaction', entry: [planned.entry] };
}

/** Shows a hidden record in the summary again: removes the tag hiding it. Pure: no I/O. */
export function unhideTransaction(record: Resource): Bundle {
  const tag = (record.meta?.tag ?? []).filter(
    (t) => !(t.system === HIDDEN_TAG.system && t.code === HIDDEN_TAG.code),
  );
  const planned = planRecord(
    { ...record, meta: { ...record.meta, tag } },
    { existing: { records: [record] } },
    newUuid,
  );
  return { resourceType: 'Bundle', type: 'transaction', entry: [planned.entry] };
}
