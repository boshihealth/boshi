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
