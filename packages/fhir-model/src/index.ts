/**
 * Boshi Health's own FHIR code systems, value sets and identifier helpers.
 * See the PRD (Technical Design → Data model) for the reasoning behind each one.
 */

/** Root of every Boshi-defined FHIR URL. boshihealth.com is owned by the project. */
export const BOSHI_FHIR_BASE = 'https://boshihealth.com/fhir';

export const CodeSystems = {
  form: `${BOSHI_FHIR_BASE}/CodeSystem/form`,
  metric: `${BOSHI_FHIR_BASE}/CodeSystem/metric`,
  source: `${BOSHI_FHIR_BASE}/CodeSystem/source`,
  pluginScope: `${BOSHI_FHIR_BASE}/CodeSystem/plugin-scope`,
  review: `${BOSHI_FHIR_BASE}/CodeSystem/review`,
  visitType: `${BOSHI_FHIR_BASE}/CodeSystem/visit-type`,
  loinc: 'http://loinc.org',
} as const;

/** Codes for the manual-entry forms (each Questionnaire's `code`). */
export const FormCodes = [
  'medical-visit',
  'dental-visit',
  'therapy-visit',
  'vision-prescription',
  'medication',
  'vaccine',
  'document-upload',
] as const;
export type FormCode = (typeof FormCodes)[number];

/** The tag put on a record that failed its US Core check (saved anyway, shown as "needs review"). */
export const NEEDS_REVIEW_TAG = { system: CodeSystems.review, code: 'needs-review' } as const;

/** Extension marking a Medplum Project as a Boshi household (one Project per household). */
export const HOUSEHOLD_EXTENSION = {
  url: `${BOSHI_FHIR_BASE}/StructureDefinition/household`,
  valueBoolean: true,
} as const;

/** Boshi-defined metric codes, for measures LOINC has no code for. */
export const MetricCodes = {
  hrvRmssd: {
    system: CodeSystems.metric,
    code: 'hrv-rmssd',
    display: 'Heart rate variability (RMSSD)',
  },
} as const;

export interface DocumentType {
  /** LOINC code. */
  readonly code: string;
  /** LOINC long common name. */
  readonly loincName: string;
  /** Plain label shown to parents. */
  readonly label: string;
}

/** Document types offered on upload. LOINC names checked against the NLM LOINC table, 2026-12-23. */
export const DocumentTypes = [
  { code: '34133-9', loincName: 'Summary of Episode Note', label: 'Continuity of Care Document' },
  { code: '11506-3', loincName: 'Progress Note', label: 'Visit note' },
  { code: '11502-2', loincName: 'Laboratory report', label: 'Lab report' },
  { code: '18748-4', loincName: 'Diagnostic imaging study', label: 'Imaging report' },
  { code: '18842-5', loincName: 'Discharge Summary', label: 'Hospital discharge summary' },
  { code: '57133-1', loincName: 'Referral Note', label: 'Referral' },
  { code: '82593-5', loincName: 'Immunization Summary Report', label: 'Vaccine record' },
  { code: '28618-7', loincName: 'Dentistry Note', label: 'Dental note' },
  { code: '34811-0', loincName: 'Optometry Note', label: 'Eye exam (optometry)' },
  { code: '34808-6', loincName: 'Ophthalmology Note', label: 'Eye exam (ophthalmology)' },
  { code: '34792-2', loincName: 'Psychology Note', label: 'Therapy note' },
  { code: '28628-6', loincName: 'Psychiatry Note', label: 'Psychiatry note' },
  { code: '51852-2', loincName: 'Letter', label: 'Letter' },
  { code: '34109-9', loincName: 'Note', label: 'Other' },
] as const satisfies readonly DocumentType[];

/**
 * `meta.source` for a record: which plugin brought it in, and from where.
 * Example: sourceUri('epic', 'https://fhir.example.org/api/FHIR/R4')
 *   → 'https://boshihealth.com/fhir/source/epic|https://fhir.example.org/api/FHIR/R4'
 */
export function sourceUri(plugin: string, origin?: string): string {
  assertSlug(plugin, 'plugin');
  const base = `${BOSHI_FHIR_BASE}/source/${plugin}`;
  return origin === undefined ? base : `${base}|${origin}`;
}

/**
 * Identifier system that holds a record's ID in its source system (the first de-duplication key).
 * `originHash` is a stable hash of the source's base URL, so two portals never collide.
 */
export function sourceIdSystem(plugin: string, originHash: string, resourceType: string): string {
  assertSlug(plugin, 'plugin');
  assertSlug(originHash, 'originHash');
  if (!/^[A-Z][A-Za-z]+$/.test(resourceType)) {
    throw new Error(`Not a FHIR resource type: ${resourceType}`);
  }
  return `${BOSHI_FHIR_BASE}/id/${plugin}/${originHash}/${resourceType}`;
}

/**
 * The `originHash` for {@link sourceIdSystem}: 16 hex digits of FNV-1a (64-bit) over the origin's
 * UTF-8 bytes. Never change it: saved identifiers depend on it staying the same. Not a secure
 * hash (it only keeps origins apart); plain JavaScript, because browsers offer `crypto.subtle`
 * only on HTTPS, and a home server may be plain HTTP.
 */
export function originHash(origin: string): string {
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(origin)) {
    hash = ((hash ^ BigInt(byte)) * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/** True if this identifier system is one of Boshi's source-ID systems (see {@link sourceIdSystem}). */
export function isSourceIdSystem(system: string | undefined): boolean {
  return system?.startsWith(`${BOSHI_FHIR_BASE}/id/`) === true;
}

/**
 * Extension on a record's source-ID identifier: when its source last changed it, as of the last
 * import. A later import only changes the record here if its source changed it after that, so
 * edits made in Boshi since are kept.
 */
export const SOURCE_UPDATED_EXTENSION_URL = `${BOSHI_FHIR_BASE}/StructureDefinition/source-last-updated`;

export type PluginAction = 'create' | 'read';

export interface PluginScope {
  readonly action: PluginAction;
  readonly resourceType: string;
}

/** Parses a plugin permission such as 'create:Observation'. Returns undefined if it is not valid. */
export function parsePluginScope(scope: string): PluginScope | undefined {
  const match = /^(create|read):([A-Z][A-Za-z]+)$/.exec(scope);
  if (!match?.[1] || !match[2]) {
    return undefined;
  }
  return { action: match[1] as PluginAction, resourceType: match[2] };
}

function assertSlug(value: string, name: string): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(value)) {
    throw new Error(`${name} must be lowercase letters, digits and dashes: ${value}`);
  }
}

// --- People and access ---

/** Code system for tags on the access policies Boshi creates in a household, so the app can find them again. */
export const ACCESS_POLICY_TAG_SYSTEM = `${BOSHI_FHIR_BASE}/CodeSystem/access-policy`;

/**
 * Tags for Boshi's own access policies (see the PRD: Key Logic 3, "Who sees whom").
 * - oneMember: one family member's records, for the member given as the policy's `patient` parameter.
 * - sharedRecords: household records that belong to no one member (doctors, clinics, forms).
 * - connector: the connector service's own login, limited to health records.
 */
export const AccessPolicyTags = {
  oneMember: { system: ACCESS_POLICY_TAG_SYSTEM, code: 'one-member' },
  sharedRecords: { system: ACCESS_POLICY_TAG_SYSTEM, code: 'shared-records' },
  connector: { system: ACCESS_POLICY_TAG_SYSTEM, code: 'connector' },
} as const;

// --- Settings ---

/**
 * Extension on the household's Project holding its usage-data choice (PRD Key Logic 8, ADR-021):
 * `valueBoolean` true = send anonymous usage data, false = don't. On by default, so a missing
 * extension means on. A server-wide setting can still turn it off for everyone.
 */
export const USAGE_DATA_EXTENSION_URL = `${BOSHI_FHIR_BASE}/StructureDefinition/usage-data`;

/** The minimal shape of a FHIR resource with extensions, so this package needs no FHIR types. */
/**
 * Extension on a login (Medplum's User) whose household is being handed to someone else, until that
 * person opens it. Kept on the login because only the server's admin can change one: on the
 * household itself, any of its admins could write it.
 */
export const HAND_OVER_EXTENSION_URL = `${BOSHI_FHIR_BASE}/StructureDefinition/household-hand-over`;

export interface HasExtensions {
  readonly extension?: readonly { readonly url: string; readonly valueBoolean?: boolean }[];
}

/** Whether the household allows anonymous usage data. Missing or unreadable means on (the default). */
export function isUsageDataOn(resource: HasExtensions | undefined): boolean {
  const value = resource?.extension?.find((e) => e.url === USAGE_DATA_EXTENSION_URL)?.valueBoolean;
  return value ?? true;
}

/** The extension recording a usage-data choice. */
export function usageDataExtension(on: boolean): { url: string; valueBoolean: boolean } {
  return { url: USAGE_DATA_EXTENSION_URL, valueBoolean: on };
}

// --- Member record ---

/** Canonical URL of a manual-entry form's Questionnaire, e.g. …/Questionnaire/vision-prescription. */
export function questionnaireUrl(form: FormCode): string {
  return `${BOSHI_FHIR_BASE}/Questionnaire/${form}`;
}

/** The plugin and origin a `meta.source` value names, or undefined if it is not a Boshi source. */
export function parseSourceUri(uri: string): { plugin: string; origin?: string } | undefined {
  const prefix = `${BOSHI_FHIR_BASE}/source/`;
  if (!uri.startsWith(prefix)) {
    return undefined;
  }
  const rest = uri.slice(prefix.length);
  const bar = rest.indexOf('|');
  const plugin = bar === -1 ? rest : rest.slice(0, bar);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(plugin)) {
    return undefined;
  }
  return bar === -1 ? { plugin } : { plugin, origin: rest.slice(bar + 1) };
}

/** The LOINC code a Continuity of Care Document is filed under (Key Logic 7). */
export const CCD_DOCUMENT_TYPE_CODE = '34133-9';

/** C-CDA template IDs (`ClinicalDocument/templateId/@root`) used to recognise an uploaded CCD. */
export const CdaTemplates = {
  /** US Realm Header, on every C-CDA document. */
  usRealmHeader: '2.16.840.1.113883.10.20.22.1.1',
  /** Continuity of Care Document. */
  ccd: '2.16.840.1.113883.10.20.22.1.2',
} as const;

/**
 * `DocumentReference.content.format` for C-CDA documents. The 2.1 code is the one US Core 9 shows;
 * the code system URL still needs checking against the v3-HL7FormatCodes value set.
 */
export const CdaFormats = {
  r11: {
    system: 'http://terminology.hl7.org/CodeSystem/v3-HL7DocumentFormatCodes',
    code: 'urn:hl7-org:sdwg:ccda-structuredBody:1.1',
  },
  r21: {
    system: 'http://terminology.hl7.org/CodeSystem/v3-HL7DocumentFormatCodes',
    code: 'urn:hl7-org:sdwg:ccda-structuredBody:2.1',
  },
} as const;

/** US Core DocumentReference category for clinical notes, used for every upload. */
export const CLINICAL_NOTE_CATEGORY = {
  system: 'http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category',
  code: 'clinical-note',
  display: 'Clinical Note',
} as const;

// --- Summary and forms ---

/**
 * Codes for the Summary's manual-entry forms, beyond the PRD's first list (FormCodes). Each is the
 * `code` of its Questionnaire in the form code system.
 */
export const SummaryFormCodes = ['allergy', 'condition', 'procedure', 'blood-type'] as const;
export type SummaryFormCode = (typeof SummaryFormCodes)[number];

/** Canonical URL of any manual-entry form's Questionnaire, including the Summary's forms. */
export function formQuestionnaireUrl(form: FormCode | SummaryFormCode): string {
  return `${BOSHI_FHIR_BASE}/Questionnaire/${form}`;
}

/** LOINC 882-1, the observation code for a blood type (checked against the NLM LOINC table, 2026-12-23). */
export const BLOOD_TYPE_CODE = {
  system: CodeSystems.loinc,
  code: '882-1',
  display: 'ABO and Rh group [Type] in Blood',
} as const;

export interface BloodType {
  /** Shown to parents, e.g. "O+". */
  readonly label: string;
  /** SNOMED CT finding, the coding US Core recommends for coded results. */
  readonly snomed: string;
  readonly snomedDisplay: string;
  /** LOINC answer (answer list LL2972-9, preferred for 882-1). */
  readonly loinc: string;
  readonly loincDisplay: string;
}

/**
 * The eight ABO and Rh(D) blood types. SNOMED CT displays checked on tx.fhir.org and LOINC answers
 * on the NLM LOINC table, 2026-12-23.
 */
export const BloodTypes = [
  {
    label: 'A+',
    snomed: '278149003',
    snomedDisplay: 'Blood group A Rh(D) positive',
    loinc: 'LA21325-8',
    loincDisplay: 'A Pos',
  },
  {
    label: 'A−',
    snomed: '278152006',
    snomedDisplay: 'Blood group A Rh(D) negative',
    loinc: 'LA21326-6',
    loincDisplay: 'A Neg',
  },
  {
    label: 'B+',
    snomed: '278150003',
    snomedDisplay: 'Blood group B Rh(D) positive',
    loinc: 'LA21327-4',
    loincDisplay: 'B Pos',
  },
  {
    label: 'B−',
    snomed: '278153001',
    snomedDisplay: 'Blood group B Rh(D) negative',
    loinc: 'LA21328-2',
    loincDisplay: 'B Neg',
  },
  {
    label: 'AB+',
    snomed: '278151004',
    snomedDisplay: 'Blood group AB Rh(D) positive',
    loinc: 'LA21323-3',
    loincDisplay: 'AB Pos',
  },
  {
    label: 'AB−',
    snomed: '278154007',
    snomedDisplay: 'Blood group AB Rh(D) negative',
    loinc: 'LA21324-1',
    loincDisplay: 'AB Neg',
  },
  {
    label: 'O+',
    snomed: '278147001',
    snomedDisplay: 'Blood group O Rh(D) positive',
    loinc: 'LA21321-7',
    loincDisplay: 'O Pos',
  },
  {
    label: 'O−',
    snomed: '278148006',
    snomedDisplay: 'Blood group O Rh(D) negative',
    loinc: 'LA21322-5',
    loincDisplay: 'O Neg',
  },
] as const satisfies readonly BloodType[];

export const SNOMED_SYSTEM = 'http://snomed.info/sct';
export const CVX_SYSTEM = 'http://hl7.org/fhir/sid/cvx';
/** National Provider Identifier: in the US, each doctor has one number everywhere. */
export const NPI_SYSTEM = 'http://hl7.org/fhir/sid/us-npi';

export interface CommonVaccine {
  /** Shown to parents and offered as a suggestion. */
  readonly label: string;
  /** CVX code; "unspecified formulation" codes, meant for doses copied from a vaccination card. */
  readonly cvx: string;
  /** The CVX short description. */
  readonly cvxDisplay: string;
}

/** Vaccines offered as suggestions on the vaccine form. CVX codes checked on tx.fhir.org, 2026-12-23. */
export const CommonVaccines = [
  { label: 'Flu (influenza)', cvx: '88', cvxDisplay: 'influenza, unspecified formulation' },
  { label: 'COVID-19', cvx: '213', cvxDisplay: 'SARS-COV-2 (COVID-19) vaccine, UNSPECIFIED' },
  { label: 'MMR (measles, mumps, rubella)', cvx: '03', cvxDisplay: 'MMR' },
  { label: 'Chickenpox (varicella)', cvx: '21', cvxDisplay: 'varicella' },
  {
    label: 'DTaP (diphtheria, tetanus, whooping cough)',
    cvx: '107',
    cvxDisplay: 'DTaP, unspecified formulation',
  },
  { label: 'Tdap booster', cvx: '115', cvxDisplay: 'Tdap' },
  {
    label: 'Td (tetanus, diphtheria)',
    cvx: '139',
    cvxDisplay: 'Td(adult) unspecified formulation',
  },
  { label: 'Polio', cvx: '89', cvxDisplay: 'polio, unspecified formulation' },
  { label: 'Hepatitis A', cvx: '85', cvxDisplay: 'Hep A, unspecified formulation' },
  { label: 'Hepatitis B', cvx: '45', cvxDisplay: 'Hep B, unspecified formulation' },
  { label: 'Hib', cvx: '17', cvxDisplay: 'Hib, unspecified formulation' },
  { label: 'Pneumococcal', cvx: '109', cvxDisplay: 'pneumococcal, unspecified formulation' },
  { label: 'Rotavirus', cvx: '122', cvxDisplay: 'rotavirus, unspecified formulation' },
  { label: 'HPV', cvx: '137', cvxDisplay: 'HPV, unspecified formulation' },
  {
    label: 'Meningococcal (MenACWY)',
    cvx: '147',
    cvxDisplay: 'meningococcal MCV4, unspecified formulation',
  },
  { label: 'Shingles (zoster)', cvx: '188', cvxDisplay: 'zoster, unspecified formulation' },
] as const satisfies readonly CommonVaccine[];

// --- Documents and care team ---

/** FHIR code system for the NUCC Health Care Provider Taxonomy (US Core provider specialties). */
export const NUCC_TAXONOMY_SYSTEM = 'http://nucc.org/provider-taxonomy';

export interface ProviderSpecialty {
  readonly system: typeof NUCC_TAXONOMY_SYSTEM;
  /** NUCC taxonomy code. */
  readonly code: string;
  /** NUCC display name. */
  readonly display: string;
  /** Plain label shown to parents. */
  readonly label: string;
}

const nucc = (code: string, display: string, label: string): ProviderSpecialty => ({
  system: NUCC_TAXONOMY_SYSTEM,
  code,
  display,
  label,
});

/**
 * Specialties offered when a parent adds a provider (`PractitionerRole.specialty`). Anything else
 * they type is kept as text. Codes and display names checked against NUCC taxonomy 26.1, 2026-12-23.
 */
export const ProviderSpecialties: readonly ProviderSpecialty[] = [
  nucc('208000000X', 'Pediatrics Physician', 'Pediatrics'),
  nucc('207Q00000X', 'Family Medicine Physician', 'Family medicine'),
  nucc('207R00000X', 'Internal Medicine Physician', 'Internal medicine'),
  nucc('1223G0001X', 'General Practice Dentistry', 'Dentist'),
  nucc('1223P0221X', 'Pediatric Dentistry', 'Pediatric dentist'),
  nucc('1223X0400X', 'Orthodontics and Dentofacial Orthopedics Dentistry', 'Orthodontist'),
  nucc('152W00000X', 'Optometrist', 'Optometry'),
  nucc('207W00000X', 'Ophthalmology Physician', 'Ophthalmology'),
  nucc('207N00000X', 'Dermatology Physician', 'Dermatology'),
  nucc('207K00000X', 'Allergy & Immunology Physician', 'Allergy and immunology'),
  nucc('207RC0000X', 'Cardiovascular Disease Physician', 'Cardiology'),
  nucc('207V00000X', 'Obstetrics & Gynecology Physician', 'Obstetrics and gynecology'),
  nucc('2084P0800X', 'Psychiatry Physician', 'Psychiatry'),
  nucc('103TC0700X', 'Clinical Psychologist', 'Psychology'),
  nucc('101YM0800X', 'Mental Health Counselor', 'Counseling'),
  nucc('225100000X', 'Physical Therapist', 'Physical therapy'),
  nucc('235Z00000X', 'Speech-Language Pathologist', 'Speech therapy'),
  nucc('207X00000X', 'Orthopaedic Surgery Physician', 'Orthopedics'),
  nucc('207Y00000X', 'Otolaryngology Physician', 'Ear, nose and throat'),
];

/**
 * `CareTeam.participant.role` for a provider the family adds: SNOMED CT "Healthcare professional
 * (occupation)", from the US Core CareTeam provider roles value set. The specialty itself lives
 * on the shared PractitionerRole, so a care team never needs updating when it changes.
 */
export const CARE_TEAM_MEMBER_ROLE = {
  system: 'http://snomed.info/sct',
  code: '223366009',
  display: 'Healthcare professional (occupation)',
} as const;

// --- Home and logs ---

/** Code on the Tasks Home shows as reminders, so other Tasks (e.g. from a future plugin) stay out. */
export const REMINDER_TASK_CODE = {
  system: `${BOSHI_FHIR_BASE}/CodeSystem/task`,
  code: 'reminder',
  display: 'Reminder',
} as const;

/** Extension on a reminder Task saying how often it comes back: daily, weekly, monthly or yearly. */
export const REMINDER_REPEATS_EXTENSION_URL = `${BOSHI_FHIR_BASE}/StructureDefinition/reminder-repeats`;

/** FHIR Observation category for vital signs (required by the vital-signs profiles). */
export const VITAL_SIGNS_CATEGORY = {
  system: 'http://terminology.hl7.org/CodeSystem/observation-category',
  code: 'vital-signs',
  display: 'Vital Signs',
} as const;

/** UCUM, the unit system vital-sign quantities must use. */
export const UCUM_SYSTEM = 'http://unitsofmeasure.org';

/** LOINC codes for measurements logged by hand. Names checked against the NLM LOINC table. */
export const MeasurementLoinc = {
  bodyWeight: { system: CodeSystems.loinc, code: '29463-7', display: 'Body weight' },
} as const;

/** US Core 9 profile for body weight. */
export const US_CORE_BODY_WEIGHT_PROFILE =
  'http://hl7.org/fhir/us/core/StructureDefinition/us-core-body-weight';

// --- Summary edits ---

/**
 * Extension on an AllergyIntolerance holding the date it ended (e.g. outgrown). FHIR R4 has no
 * abatement element for allergies (only `allergyintolerance-resolutionAge`, an age, not a date), so
 * Boshi keeps the date here and sets clinicalStatus to inactive.
 */
export const ALLERGY_END_DATE_EXTENSION_URL = `${BOSHI_FHIR_BASE}/StructureDefinition/allergy-end-date`;

/**
 * On a record the family said is not the same as one from another source that looks alike: always
 * listed on its own. Like the hidden tag, it stays when a later sync updates the record.
 */
export const SEPARATE_TAG = {
  system: `${BOSHI_FHIR_BASE}/CodeSystem/same-record`,
  code: 'separate',
  display: 'Not the same as records from other sources',
} as const;

/**
 * Tag the family puts on a record that came from a portal or an imported file to keep it off the
 * summary. The record itself is left as its source sent it (the family can't edit those).
 */
export const HIDDEN_TAG = {
  system: `${BOSHI_FHIR_BASE}/CodeSystem/visibility`,
  code: 'hidden',
  display: 'Hidden by the family',
} as const;

// ---------------------------------------------------------------------------------------------
// Linked profiles

/**
 * Identifier system for one person across households. Someone with one login can be a family
 * member in several households (each a separate Medplum Project with its own Patient); every one
 * of those Patients carries the same value, a UUID Boshi makes, so Boshi treats them as one person.
 * The login is what links them: the accounts service stamps the value, never a parent by hand.
 */
export const PERSON_ID_SYSTEM = `${BOSHI_FHIR_BASE}/person-id`;

interface HasIdentifiers {
  identifier?: { system?: string; value?: string }[] | undefined;
}

/** The Boshi person ID on a member record, if it has one. */
export function personIdOf(resource: HasIdentifiers | undefined): string | undefined {
  return resource?.identifier?.find((i) => i.system === PERSON_ID_SYSTEM && i.value)?.value;
}

/** The record's identifiers with this person ID in place of any other (others kept as they are). */
export function withPersonId<T extends { system?: string; value?: string }>(
  identifiers: readonly T[] | undefined,
  personId: string,
): (T | { system: string; value: string })[] {
  return [
    ...(identifiers ?? []).filter((i) => i.system !== PERSON_ID_SYSTEM),
    { system: PERSON_ID_SYSTEM, value: personId },
  ];
}

// ---------------------------------------------------------------------------------------------
// Visits (dental and therapy visit forms)

export interface VisitType {
  /** Code in the Boshi visit-type code system (`Encounter.type`). */
  readonly code: string;
  /** Plain name shown to parents, also the code's display. */
  readonly display: string;
  /** LOINC document type of the visit's notes (`DocumentReference.type`). */
  readonly note: { readonly code: string; readonly display: string };
}

/**
 * The kinds of visit the family logs by hand (a doctor, the dentist, therapy or a psychiatrist). Each is an `Encounter.type` coding in Boshi's
 * visit-type code system (no standard code system names these visit kinds plainly), and each
 * names the LOINC note type its notes are filed under (PRD, "Resources per v1 feature"; LOINC
 * names checked against the NLM LOINC table, 2026-12-23, as in DocumentTypes).
 */
export const VisitTypes = {
  medical: {
    code: 'medical-visit',
    display: 'Doctor visit',
    note: { code: '11506-3', display: 'Progress Note' },
  },
  dental: {
    code: 'dental-visit',
    display: 'Dental visit',
    note: { code: '28618-7', display: 'Dentistry Note' },
  },
  therapy: {
    code: 'therapy-visit',
    display: 'Therapy visit',
    note: { code: '34792-2', display: 'Psychology Note' },
  },
  psychiatry: {
    code: 'psychiatry-visit',
    display: 'Psychiatry visit',
    note: { code: '28628-6', display: 'Psychiatry Note' },
  },
} as const satisfies Record<string, VisitType>;
export type VisitKind = keyof typeof VisitTypes;

/** The visit kind an `Encounter.type` coding names, if it is one of Boshi's visit types. */
export function visitKindOf(
  coding: { system?: string | undefined; code?: string | undefined } | undefined,
): VisitKind | undefined {
  if (coding?.system !== CodeSystems.visitType) {
    return undefined;
  }
  return (Object.keys(VisitTypes) as VisitKind[]).find((k) => VisitTypes[k].code === coding.code);
}
