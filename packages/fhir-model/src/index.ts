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
  loinc: 'http://loinc.org',
} as const;

/** Codes for the manual-entry forms (each Questionnaire's `code`). */
export const FormCodes = [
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
 */
export const AccessPolicyTags = {
  oneMember: { system: ACCESS_POLICY_TAG_SYSTEM, code: 'one-member' },
  sharedRecords: { system: ACCESS_POLICY_TAG_SYSTEM, code: 'shared-records' },
} as const;

// --- Settings ---

/**
 * Extension on the household's Project holding its usage-data choice (PRD Key Logic 8, ADR-021):
 * `valueBoolean` true = send anonymous usage data, false = don't. On by default, so a missing
 * extension means on. A server-wide setting can still turn it off for everyone.
 */
export const USAGE_DATA_EXTENSION_URL = `${BOSHI_FHIR_BASE}/StructureDefinition/usage-data`;

/** The minimal shape of a FHIR resource with extensions, so this package needs no FHIR types. */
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
