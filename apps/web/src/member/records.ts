import { DocumentTypes, NEEDS_REVIEW_TAG, parseSourceUri } from '@boshi/fhir-model';
import type {
  AllergyIntolerance,
  CodeableConcept,
  Condition,
  DocumentReference,
  Immunization,
  MedicationRequest,
  MedicationStatement,
  Resource,
  VisionPrescription,
  VisionPrescriptionLensSpecification,
} from '@medplum/fhirtypes';

/** One line in a member's record, in plain words. */
export interface RecordItem {
  id: string;
  title: string;
  /** FHIR date or dateTime; used to sort newest first and shown formatted. */
  date?: string;
  /** A short extra line, e.g. the dose or "No longer active". */
  detail?: string;
  /** Where it came from, e.g. "Added by your family" or "From Epic (fhir.example.org)". */
  source?: string;
  /** Flagged by the US Core check (ADR-019). */
  needsReview: boolean;
}

/** Plain-language names for plugins; anything else is shown capitalised. */
const PLUGIN_NAMES: Record<string, string> = {
  manual: 'Added by your family',
  'file-import': 'Imported from a file',
  epic: 'From Epic',
};

/** Where a record came from, from its `meta.source`, or undefined if nothing is recorded. */
export function describeSource(source: string | undefined): string | undefined {
  if (!source) {
    return undefined;
  }
  const parsed = parseSourceUri(source);
  if (!parsed) {
    return 'From another app';
  }
  const name =
    PLUGIN_NAMES[parsed.plugin] ??
    `From ${parsed.plugin.charAt(0).toUpperCase()}${parsed.plugin.slice(1)}`;
  if (!parsed.origin) {
    return name;
  }
  try {
    return `${name} (${new URL(parsed.origin).hostname})`;
  } catch {
    return name;
  }
}

const MONTHS = { month: 'short', timeZone: 'UTC' } as const;

/**
 * "Mar 14, 2025" for a FHIR date or dateTime; "Mar 2025" or "2025" for partial dates.
 * Date-only values are read as calendar days, so they never shift with the time zone.
 */
export function formatRecordDate(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
  if (match) {
    const [, year, month, day] = match;
    if (!month) {
      return year;
    }
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, day ? Number(day) : 1));
    return day
      ? date.toLocaleDateString('en-US', { ...MONTHS, day: 'numeric', year: 'numeric' })
      : date.toLocaleDateString('en-US', { ...MONTHS, year: 'numeric' });
  }
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    return value;
  }
  return new Date(time).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Newest first; undated items last. */
export function sortNewestFirst(items: RecordItem[]): RecordItem[] {
  const key = (item: RecordItem) => (item.date ? Date.parse(item.date) || 0 : -Infinity);
  return [...items].sort((a, b) => key(b) - key(a));
}

/** The friendliest name a code has: its text, then a display, then the bare code. */
export function conceptName(concept: CodeableConcept | undefined): string | undefined {
  return (
    concept?.text ??
    concept?.coding?.find((c) => c.display)?.display ??
    concept?.coding?.find((c) => c.code)?.code
  );
}

function base(resource: Resource, title: string): RecordItem {
  const item: RecordItem = {
    id: resource.id ?? '',
    title,
    needsReview:
      resource.meta?.tag?.some(
        (t) => t.system === NEEDS_REVIEW_TAG.system && t.code === NEEDS_REVIEW_TAG.code,
      ) ?? false,
  };
  const source = describeSource(resource.meta?.source);
  if (source) {
    item.source = source;
  }
  return item;
}

function withOptional(item: RecordItem, date?: string, detail?: string): RecordItem {
  if (date) {
    item.date = date;
  }
  if (detail) {
    item.detail = detail;
  }
  return item;
}

const statusOf = (concept: CodeableConcept | undefined) => concept?.coding?.[0]?.code;

export function medicationItem(med: MedicationRequest | MedicationStatement): RecordItem {
  const title =
    conceptName(med.medicationCodeableConcept) ??
    med.medicationReference?.display ??
    'Unnamed medicine';
  const dose =
    med.resourceType === 'MedicationRequest'
      ? med.dosageInstruction?.[0]?.text
      : med.dosage?.[0]?.text;
  const stopped = ['stopped', 'completed', 'cancelled', 'entered-in-error'].includes(med.status);
  const detail = [dose, stopped ? 'No longer taking' : undefined].filter(Boolean).join(' · ');
  const date =
    med.resourceType === 'MedicationRequest'
      ? med.authoredOn
      : (med.effectiveDateTime ?? med.effectivePeriod?.start ?? med.dateAsserted);
  return withOptional(base(med, title), date, detail);
}

export function immunizationItem(imm: Immunization): RecordItem {
  const title = conceptName(imm.vaccineCode) ?? 'Vaccine';
  const detail = imm.status === 'not-done' ? 'Not given' : undefined;
  return withOptional(base(imm, title), imm.occurrenceDateTime ?? imm.recorded, detail);
}

export function allergyItem(allergy: AllergyIntolerance): RecordItem {
  const title = conceptName(allergy.code) ?? 'Allergy';
  const reaction = conceptName(allergy.reaction?.[0]?.manifestation[0]);
  const status = statusOf(allergy.clinicalStatus);
  const detail = [
    reaction ? `Reaction: ${reaction}` : undefined,
    allergy.criticality === 'high' ? 'Serious' : undefined,
    status === 'inactive' || status === 'resolved' ? 'No longer active' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  return withOptional(base(allergy, title), allergy.onsetDateTime ?? allergy.recordedDate, detail);
}

export function conditionItem(condition: Condition): RecordItem {
  const title = conceptName(condition.code) ?? 'Condition';
  const status = statusOf(condition.clinicalStatus);
  const detail =
    status === 'active' || status === 'recurrence' || status === 'relapse'
      ? 'Current'
      : status === 'resolved' || status === 'remission' || status === 'inactive'
        ? 'Resolved'
        : undefined;
  return withOptional(
    base(condition, title),
    condition.onsetDateTime ?? condition.onsetPeriod?.start ?? condition.recordedDate,
    detail,
  );
}

const signed = (n: number) => (n > 0 ? `+${n.toFixed(2)}` : n.toFixed(2));

/** "-1.25 -0.50 × 180, add +2.00" for one eye. */
export function describeLens(lens: VisionPrescriptionLensSpecification): string {
  const parts: string[] = [];
  const sphere = lens.sphere ?? lens.power;
  if (sphere !== undefined) {
    parts.push(sphere === 0 ? 'Plano' : signed(sphere));
  }
  if (lens.cylinder !== undefined) {
    parts.push(signed(lens.cylinder) + (lens.axis === undefined ? '' : ` × ${String(lens.axis)}`));
  }
  if (lens.add !== undefined) {
    parts.push(`add ${signed(lens.add)}`);
  }
  return parts.join(' ');
}

export function visionItem(vp: VisionPrescription): RecordItem {
  const contact = vp.lensSpecification.some((l) => l.product.coding?.[0]?.code === 'contact');
  const title = contact ? 'Contact lens prescription' : 'Glasses prescription';
  const eyes = (['right', 'left'] as const).flatMap((eye) => {
    const lens = vp.lensSpecification.find((l) => l.eye === eye);
    return lens ? [`${eye === 'right' ? 'Right' : 'Left'}: ${describeLens(lens)}`] : [];
  });
  const doctor = vp.prescriber.display;
  const detail = [...eyes, doctor ? `By ${doctor}` : undefined].filter(Boolean).join(' · ');
  return withOptional(base(vp, title), vp.dateWritten, detail);
}

/** The plain label of a document's type, e.g. "Lab report". */
export function documentTypeLabel(type: CodeableConcept | undefined): string | undefined {
  const code = type?.coding?.find((c) => c.system === 'http://loinc.org')?.code;
  return DocumentTypes.find((t) => t.code === code)?.label ?? conceptName(type);
}

/** When a document is about (the visit or report date), else when it was filed. */
export const documentDate = (doc: DocumentReference) => doc.context?.period?.start ?? doc.date;

export function documentItem(doc: DocumentReference): RecordItem {
  const typeLabel = documentTypeLabel(doc.type);
  const title = doc.description ?? doc.content[0]?.attachment.title ?? typeLabel ?? 'Document';
  const detail = [
    title === typeLabel ? undefined : typeLabel,
    doc.status === 'superseded' ? 'Replaced by a newer version' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  return withOptional(base(doc, title), documentDate(doc), detail);
}
