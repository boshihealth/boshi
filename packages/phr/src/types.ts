import type { Attachment, Resource } from '@medplum/fhirtypes';

/**
 * Health record types that belong to one member, each found by its `patient` search parameter.
 * Export searches each; import only ever writes these (plus {@link SHARED_RECORD_TYPES} and
 * Provenance), so a file can never add logins, access policies, bots or anything else that
 * changes who can see what.
 */
export const MEMBER_RECORD_TYPES = [
  'AllergyIntolerance',
  'Appointment',
  'CarePlan',
  'CareTeam',
  'ClinicalImpression',
  'Condition',
  'Coverage',
  'Device',
  'DiagnosticReport',
  'DocumentReference',
  'Encounter',
  'FamilyMemberHistory',
  'Goal',
  'Immunization',
  'ImmunizationRecommendation',
  'Media',
  'MedicationAdministration',
  'MedicationDispense',
  'MedicationRequest',
  'MedicationStatement',
  'NutritionOrder',
  'Observation',
  'Procedure',
  'QuestionnaireResponse',
  'RelatedPerson',
  'RiskAssessment',
  'ServiceRequest',
  'Specimen',
  'Task',
  'VisionPrescription',
] as const;

/**
 * Records shared by the household (doctors, clinics, medicines): exported and imported only when
 * a member's record points to them, and roles only for a provider that is included.
 */
export const SHARED_RECORD_TYPES = [
  'Practitioner',
  'PractitionerRole',
  'Organization',
  'Location',
  'Medication',
] as const;

export type MemberRecordType = (typeof MEMBER_RECORD_TYPES)[number];
export type SharedRecordType = (typeof SHARED_RECORD_TYPES)[number];

export const isMemberRecordType = (type: string): type is MemberRecordType =>
  (MEMBER_RECORD_TYPES as readonly string[]).includes(type);

export const isSharedRecordType = (type: string): type is SharedRecordType =>
  (SHARED_RECORD_TYPES as readonly string[]).includes(type);

/**
 * The files a record holds: document content, media, and a report's presented form. Returns the
 * attachment objects themselves, so the caller can fill in data or a URL in place.
 */
export function attachmentsOf(resource: Resource): Attachment[] {
  switch (resource.resourceType) {
    case 'DocumentReference':
      return present(present(resource.content).map((c) => c.attachment));
    case 'Media':
      return present([resource.content]);
    case 'DiagnosticReport':
      return resource.presentedForm ?? [];
    default:
      return [];
  }
}

/** What is really there: a file from elsewhere can lack fields FHIR requires. */
function present<T>(list: (T | undefined)[] | undefined): T[] {
  return (list ?? []).filter((v) => v !== undefined);
}

/** `meta` keys kept when a record leaves or enters a household; Medplum's own (project, author, compartment…) are dropped. */
const KEPT_META = ['versionId', 'lastUpdated', 'source', 'profile', 'security', 'tag'] as const;

/** A copy of `meta` with only the portable keys, or undefined when none is left. */
export function portableMeta(
  meta: Resource['meta'],
  keep: readonly (typeof KEPT_META)[number][] = KEPT_META,
): Resource['meta'] {
  if (!meta) {
    return undefined;
  }
  const kept = Object.fromEntries(
    keep.filter((k) => meta[k] !== undefined).map((k) => [k, meta[k]]),
  ) as Resource['meta'];
  return kept && Object.keys(kept).length > 0 ? kept : undefined;
}
