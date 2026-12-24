import type {
  Bundle,
  BundleEntry,
  Composition,
  CompositionSection,
  Patient,
  Resource,
} from '@medplum/fhirtypes';
import { portableMeta } from './types.ts';
import { patientName } from './parse.ts';

/** LOINC 11503-0 "Medical records": the cover page's type, as the file holds a whole record. */
export const COVER_PAGE_TYPE = {
  system: 'http://loinc.org',
  code: '11503-0',
  display: 'Medical records',
} as const;

/** Section titles on the cover page, in plain words; other types use their FHIR name. */
const SECTION_TITLES: Record<string, string> = {
  AllergyIntolerance: 'Allergies',
  Appointment: 'Appointments',
  CarePlan: 'Care plans',
  CareTeam: 'Care teams',
  Condition: 'Conditions',
  Coverage: 'Insurance',
  Device: 'Devices',
  DiagnosticReport: 'Reports',
  DocumentReference: 'Documents and notes',
  Encounter: 'Visits',
  FamilyMemberHistory: 'Family history',
  Goal: 'Goals',
  Immunization: 'Vaccines',
  Location: 'Places',
  Medication: 'Medicines',
  MedicationRequest: 'Medications',
  MedicationStatement: 'Medications taken',
  Observation: 'Measurements and results',
  Organization: 'Clinics and organizations',
  Practitioner: 'Providers',
  PractitionerRole: 'Provider roles',
  Procedure: 'Procedures',
  Provenance: 'Where records came from',
  QuestionnaireResponse: 'Form answers',
  RelatedPerson: 'Related people',
  ServiceRequest: 'Orders and referrals',
  Task: 'Reminders and tasks',
  VisionPrescription: 'Glasses and contact lenses',
};

export interface ExportInput {
  /** The members exported: one for a member's record, all of them for a household. */
  patients: Patient[];
  /** Their records (anything but Patients), as read from the server. */
  records: Resource[];
  /** The household's name, used in the cover page title of a household export. */
  householdName?: string;
  /** When the export was made (an instant). */
  now: string;
  /** The server's FHIR base URL ending in "/", e.g. "https://boshi.example/fhir/R4/", for `fullUrl`s. */
  fhirBaseUrl: string;
  /** Makes the cover page's id and the Bundle identifier; for tests. */
  newId: () => string;
}

/**
 * A copy of a record fit to leave the household: Medplum's own `meta` (project, author,
 * compartment) removed; everything else, including where it came from, kept as is.
 */
export function cleanForExport<T extends Resource>(resource: T): T {
  const copy = structuredClone(resource);
  const meta = portableMeta(copy.meta);
  if (meta) {
    copy.meta = meta;
  } else {
    delete copy.meta;
  }
  return copy;
}

/**
 * The export as an HL7 PHR format Bundle (type collection): a cover page (Composition) first,
 * then each member, then their records. The cover page lists every record by section, so a
 * person or another app can see what the file holds. Pure: no I/O.
 */
export function buildExportBundle(input: ExportInput): Bundle {
  const { patients, records, now, fhirBaseUrl, newId } = input;
  const ref = (r: Resource) => `${r.resourceType}/${r.id ?? ''}`;
  const one = patients.length === 1 ? patients[0] : undefined;
  const title = one
    ? `Health record of ${patientName(one)}`
    : `Health records of the ${input.householdName ?? 'household'}`;

  const byType = new Map<string, Resource[]>();
  for (const record of records) {
    byType.set(record.resourceType, [...(byType.get(record.resourceType) ?? []), record]);
  }
  const section: CompositionSection[] = [
    {
      title: patients.length === 1 ? 'Person' : 'People',
      entry: patients.map((p) => ({ reference: ref(p) })),
    },
    ...[...byType.keys()].sort().map((type) => ({
      title: SECTION_TITLES[type] ?? type,
      entry: (byType.get(type) ?? []).map((r) => ({ reference: ref(r) })),
    })),
  ];
  const cover: Composition = {
    resourceType: 'Composition',
    id: newId(),
    status: 'final',
    type: { coding: [COVER_PAGE_TYPE], text: 'Health record export' },
    date: now,
    title,
    author: [{ display: 'Boshi Health' }],
    ...(one ? { subject: { reference: ref(one), display: patientName(one) } } : {}),
    section,
  };

  const entry = (r: Resource): BundleEntry => ({
    fullUrl: `${fhirBaseUrl}${ref(r)}`,
    resource: cleanForExport(r),
  });
  return {
    resourceType: 'Bundle',
    type: 'collection',
    identifier: { system: 'urn:ietf:rfc:3986', value: `urn:uuid:${newId()}` },
    timestamp: now,
    entry: [
      { fullUrl: `urn:uuid:${cover.id ?? ''}`, resource: cover },
      ...patients.map(entry),
      ...records.map(entry),
    ],
  };
}

/** The same records as NDJSON, one per line: the HL7 PHR format's `.phr` file. */
export function toNdjson(bundle: Bundle): string {
  return (bundle.entry ?? [])
    .flatMap((e) => (e.resource ? [JSON.stringify(e.resource)] : []))
    .map((line) => `${line}\n`)
    .join('');
}
