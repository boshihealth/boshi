import {
  allergyEndDate,
  hasEnded,
  isHidden,
  localDate,
  noteText,
  visitKind,
  type SavedVisit,
} from '@boshi/forms';
import {
  BLOOD_TYPE_CODE,
  BloodTypes,
  CodeSystems,
  DocumentTypes,
  NEEDS_REVIEW_TAG,
  parseSourceUri,
  SNOMED_SYSTEM,
  VisitTypes,
} from '@boshi/fhir-model';
import type {
  AllergyIntolerance,
  CodeableConcept,
  Condition,
  DocumentReference,
  Encounter,
  Immunization,
  MedicationRequest,
  MedicationStatement,
  Observation,
  Procedure,
  Resource,
  VisionPrescription,
  VisionPrescriptionLensSpecification,
} from '@medplum/fhirtypes';

/** How a badge on a record reads: good news, needs attention, or just a fact. */
export type BadgeTone = 'good' | 'attention' | 'neutral';

export interface RecordBadge {
  label: string;
  tone: BadgeTone;
}

/** One line in a record's details view, e.g. { label: 'Dose', value: '1 tablet at bedtime' }. */
export interface RecordFact {
  label: string;
  value: string;
}

/** One line in a member's record, in plain words. */
export interface RecordItem {
  id: string;
  title: string;
  /** FHIR date or dateTime; used to sort newest first and shown formatted. */
  date?: string;
  /** A short extra line, e.g. the dose or "Since Mar 2019". */
  detail?: string;
  /** Where it came from, e.g. "Added by your family" or "From Epic (fhir.example.org)". */
  source?: string;
  /** Flagged by the US Core check (ADR-019). */
  needsReview: boolean;
  /** Status badges, only when the record says so (e.g. Active, Severe). */
  badges?: RecordBadge[];
  /** Stopped, resolved or no longer active: listed under "Hidden and past". */
  inactive?: boolean;
  /** Hidden by the family (portal or file records): listed under "Hidden and past". */
  hidden?: boolean;
  /** The record's fields in plain words, for its details view. */
  facts?: RecordFact[];
  /** When it was last saved in Boshi (meta.lastUpdated). */
  updated?: string;
  /** Eye prescriptions only: each eye's numbers, e.g. { label: 'Right eye (OD)', value: '-1.25' }. */
  eyes?: RecordFact[];
  /** The record itself (Summary items only), for editing or removing it. */
  resource?: Resource;
  /** The same record as other sources have it (see same-record.ts). */
  copies?: RecordItem[];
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
  if (resource.meta?.lastUpdated) {
    item.updated = resource.meta.lastUpdated;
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

/** Joins the parts that exist with " · ". */
const line = (...parts: (string | undefined | false)[]) =>
  parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' · ');

/** Facts with a value, in order. */
function facts(...pairs: [string, string | undefined][]): RecordFact[] {
  return pairs.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

/** Adds the summary-only fields (badges, inactive, facts) to an item. */
function withSummary(
  item: RecordItem,
  extra: { badges?: (RecordBadge | false | undefined)[]; inactive?: boolean; facts: RecordFact[] },
): RecordItem {
  const badges = (extra.badges ?? []).filter((b): b is RecordBadge => Boolean(b));
  if (badges.length > 0) {
    item.badges = badges;
  }
  if (extra.inactive) {
    item.inactive = true;
  }
  item.facts = extra.facts;
  return item;
}

/** A summary item that carries its record, so the details sheet can edit or remove it. */
function summaryItem(
  resource: Resource,
  item: RecordItem,
  extra: { badges?: (RecordBadge | false | undefined)[]; inactive?: boolean; facts: RecordFact[] },
): RecordItem {
  const result = withSummary(item, extra);
  result.resource = resource;
  return result;
}

/** Whether an end date has been reached, so the thing it ends is over. */
const ended = (end: string | undefined, today: Date) => hasEnded(end, localDate(today));

/** "Ended Mar 14, 2025" (or just "Ended" without a date): the badge of something over. */
const endedBadge = (end: string | undefined): RecordBadge => ({
  label: end ? `Ended ${formatRecordDate(end) ?? ''}` : 'Ended',
  tone: 'neutral',
});

/** "Mar 2019 – Jun 2020", "Since Mar 2019", or undefined without a start date. */
function period(start: string | undefined, end: string | undefined): string | undefined {
  const from = formatRecordDate(start);
  const to = formatRecordDate(end);
  if (from && to) {
    return `${from} – ${to}`;
  }
  return from ? `Since ${from}` : undefined;
}

const statusOf = (concept: CodeableConcept | undefined) => concept?.coding?.[0]?.code;

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Records marked as entered in error are mistakes, not history: never listed anywhere. */
export function isMistake(resource: Resource): boolean {
  const fields = resource as { status?: unknown; verificationStatus?: CodeableConcept };
  return (
    fields.status === 'entered-in-error' ||
    statusOf(fields.verificationStatus) === 'entered-in-error'
  );
}

/**
 * Whether a record counts as current information: not a mistake, and not hidden by the family
 * (hidden records are still listed, folded away under "Hidden and past").
 */
export function isShown(resource: Resource): boolean {
  return !isMistake(resource) && !isHidden(resource);
}

/** Whether the family can edit and remove a record: only what they entered themselves. */
export function isFamilyEntered(resource: Resource): boolean {
  return parseSourceUri(resource.meta?.source ?? '')?.plugin === 'manual';
}

const STOPPED_MEDICINE = ['stopped', 'completed', 'cancelled', 'entered-in-error'];

export function medicationItem(
  med: MedicationRequest | MedicationStatement,
  today = new Date(),
): RecordItem {
  const title =
    conceptName(med.medicationCodeableConcept) ??
    med.medicationReference?.display ??
    'Unnamed medicine';
  const dosage =
    med.resourceType === 'MedicationRequest' ? med.dosageInstruction?.[0] : med.dosage?.[0];
  const reason = conceptName(med.reasonCode?.[0]);
  const bounds = dosage?.timing?.repeat?.boundsPeriod;
  const end =
    bounds?.end ??
    (med.resourceType === 'MedicationStatement' ? med.effectivePeriod?.end : undefined);
  // The dates decide; a status saying it stopped (e.g. from a portal) counts too.
  const stopped = ended(end, today) || STOPPED_MEDICINE.includes(med.status);
  const asNeeded =
    dosage?.asNeededBoolean === true || dosage?.asNeededCodeableConcept !== undefined;
  const started =
    bounds?.start ??
    (med.resourceType === 'MedicationRequest'
      ? med.authoredOn
      : (med.effectiveDateTime ?? med.effectivePeriod?.start));
  const date =
    med.resourceType === 'MedicationRequest'
      ? med.authoredOn
      : (med.effectiveDateTime ?? med.effectivePeriod?.start ?? med.dateAsserted);
  const detail =
    line(dosage?.text, reason && `For ${reason.toLowerCase()}`) || period(started, end);
  const prescriber =
    med.resourceType === 'MedicationRequest' && med.reportedBoolean !== true
      ? med.requester?.display
      : undefined;
  return summaryItem(med, withOptional(base(med, title), date, detail), {
    badges: [
      stopped ? endedBadge(end) : med.status === 'active' && { label: 'Active', tone: 'good' },
      !stopped && !!end && { label: `Until ${formatRecordDate(end) ?? end}`, tone: 'neutral' },
      med.status === 'on-hold' && { label: 'On hold', tone: 'neutral' },
      !stopped && asNeeded && { label: 'As needed', tone: 'neutral' },
    ],
    inactive: stopped,
    facts: facts(
      ['Medicine', title],
      ['Dose and how to take it', dosage?.text],
      ['Taken only when needed', asNeeded ? 'Yes' : undefined],
      ['What it is for', reason],
      ['Start date', formatRecordDate(started)],
      ['End date', formatRecordDate(end)],
      ['Prescribed by', prescriber],
    ),
  });
}

export function immunizationItem(imm: Immunization): RecordItem {
  const title = conceptName(imm.vaccineCode) ?? 'Vaccine';
  const date = imm.occurrenceDateTime ?? imm.recorded;
  const where = imm.location?.display ?? imm.performer?.[0]?.actor.display;
  const notGiven = imm.status === 'not-done';
  return summaryItem(
    imm,
    withOptional(base(imm, title), date, line(formatRecordDate(date), where)),
    {
      badges: [notGiven && { label: 'Not given', tone: 'neutral' }],
      inactive: notGiven,
      facts: facts(
        ['Vaccine', title],
        [notGiven ? 'Date' : 'Date given', formatRecordDate(date)],
        ['Where it was given', where],
        [
          'Dose',
          imm.protocolApplied?.[0]?.doseNumberString ??
            (imm.protocolApplied?.[0]?.doseNumberPositiveInt === undefined
              ? undefined
              : String(imm.protocolApplied[0].doseNumberPositiveInt)),
        ],
        ['Lot number', imm.lotNumber],
        ['Notes', imm.note?.map((n) => n.text).join('\n')],
      ),
    },
  );
}

export function allergyItem(allergy: AllergyIntolerance, today = new Date()): RecordItem {
  const title = conceptName(allergy.code) ?? 'Allergy';
  const reaction = allergy.reaction?.[0];
  const what = conceptName(reaction?.manifestation[0]);
  const severity = reaction?.severity;
  const status = statusOf(allergy.clinicalStatus);
  const end = allergyEndDate(allergy);
  const inactive = ended(end, today) || status === 'inactive' || status === 'resolved';
  const date = allergy.onsetDateTime ?? allergy.recordedDate;
  return summaryItem(
    allergy,
    withOptional(base(allergy, title), date, what ? `Reaction: ${what}` : undefined),
    {
      badges: [
        severity === 'severe'
          ? { label: 'Severe', tone: 'attention' }
          : allergy.criticality === 'high' && { label: 'High risk', tone: 'attention' },
        inactive ? endedBadge(end) : status === 'active' && { label: 'Active', tone: 'good' },
      ],
      inactive,
      facts: facts(
        ['Allergic to', title],
        [
          'What happens',
          allergy.reaction
            ?.flatMap((r) => r.manifestation.map(conceptName))
            .filter(Boolean)
            .join(', '),
        ],
        ['How bad', severity && capitalise(severity)],
        ['Risk', allergy.criticality === 'high' ? 'High' : undefined],
        ['Start date', formatRecordDate(allergy.onsetDateTime)],
        ['End date', formatRecordDate(end)],
        ['Notes', allergy.note?.map((n) => n.text).join('\n')],
      ),
    },
  );
}

export function conditionItem(condition: Condition, today = new Date()): RecordItem {
  const title = conceptName(condition.code) ?? 'Condition';
  const status = statusOf(condition.clinicalStatus);
  const end = condition.abatementDateTime ?? condition.abatementPeriod?.end;
  const active =
    !ended(end, today) && (status === 'active' || status === 'recurrence' || status === 'relapse');
  const resolved =
    ended(end, today) || status === 'resolved' || status === 'remission' || status === 'inactive';
  const onset = condition.onsetDateTime ?? condition.onsetPeriod?.start;
  const note = condition.note?.map((n) => n.text).join('\n');
  return summaryItem(
    condition,
    withOptional(
      base(condition, title),
      onset ?? condition.recordedDate,
      period(onset, end) ?? (note && note.length <= 60 ? note : undefined),
    ),
    {
      badges: [resolved ? endedBadge(end) : active && { label: 'Active', tone: 'good' }],
      inactive: resolved,
      facts: facts(
        ['Condition', title],
        ['Start date', formatRecordDate(onset)],
        ['End date', formatRecordDate(end)],
        ['Notes', note],
      ),
    },
  );
}

const PROCEDURE_STATUS: Partial<Record<Procedure['status'], string>> = {
  preparation: 'Planned',
  'in-progress': 'In progress',
  'not-done': 'Not done',
  stopped: 'Stopped',
  'on-hold': 'On hold',
};

export function procedureItem(procedure: Procedure): RecordItem {
  const title = conceptName(procedure.code) ?? 'Procedure';
  const date = procedure.performedDateTime ?? procedure.performedPeriod?.start;
  const performers = line(...(procedure.performer ?? []).map((p) => p.actor.display));
  const who = performers === '' ? procedure.location?.display : performers.replace(/ · /g, ', ');
  const status = PROCEDURE_STATUS[procedure.status];
  return summaryItem(
    procedure,
    withOptional(base(procedure, title), date, line(formatRecordDate(date), who)),
    {
      badges: [status ? { label: status, tone: 'neutral' } : undefined],
      facts: facts(
        ['Procedure', title],
        ['Date', formatRecordDate(date)],
        ['Done by or at', who],
        ['Why', conceptName(procedure.reasonCode?.[0])],
        ['Notes', procedure.note?.map((n) => n.text).join('\n')],
      ),
    },
  );
}

/** A member's blood type, from the newest blood type Observation (LOINC 882-1). */
export function currentBloodType(
  observations: Observation[],
): { label: string; observation: Observation } | undefined {
  const typed = observations.filter(
    (o) =>
      isShown(o) &&
      o.status !== 'cancelled' &&
      o.code.coding?.some(
        (c) => c.system === BLOOD_TYPE_CODE.system && c.code === BLOOD_TYPE_CODE.code,
      ),
  );
  const when = (o: Observation) =>
    Date.parse(o.issued ?? o.effectiveDateTime ?? o.meta?.lastUpdated ?? '') || 0;
  const newest = [...typed].sort((a, b) => when(b) - when(a))[0];
  if (!newest) {
    return undefined;
  }
  const value = newest.valueCodeableConcept;
  const known = BloodTypes.find((t) =>
    value?.coding?.some(
      (c) =>
        (c.system === SNOMED_SYSTEM && c.code === t.snomed) ||
        (c.system === CodeSystems.loinc && c.code === t.loinc),
    ),
  );
  const label = known?.label ?? conceptName(value) ?? newest.valueString;
  return label ? { label, observation: newest } : undefined;
}

/** A member's blood type as a summary item, for its details sheet. */
export function bloodTypeItem(label: string, observation: Observation): RecordItem {
  return summaryItem(
    observation,
    withOptional(base(observation, `Blood type ${label}`), observation.effectiveDateTime),
    {
      facts: facts(
        ['Blood type', label],
        ['Date tested', formatRecordDate(observation.effectiveDateTime)],
      ),
    },
  );
}

/** Current items first (newest first), then stopped or resolved ones (newest first). */
export function sortForSummary(items: RecordItem[]): RecordItem[] {
  const sorted = sortNewestFirst(items);
  return [...sorted.filter((i) => !i.inactive), ...sorted.filter((i) => i.inactive)];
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
  const lenses = (['right', 'left'] as const).flatMap((eye) => {
    const lens = vp.lensSpecification.find((l) => l.eye === eye);
    return lens ? [{ eye, value: describeLens(lens) }] : [];
  });
  const doctor = vp.prescriber.display;
  const detail = [
    ...lenses.map((l) => `${l.eye === 'right' ? 'Right' : 'Left'}: ${l.value}`),
    doctor ? `By ${doctor}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const note = vp.lensSpecification.find((l) => l.note?.[0]?.text)?.note?.[0]?.text;
  const item = summaryItem(vp, withOptional(base(vp, title), vp.dateWritten, detail), {
    inactive: vp.status === 'cancelled',
    facts: facts(
      ['Prescription', title],
      ['Date', formatRecordDate(vp.dateWritten)],
      ['Eye doctor', doctor],
      ...lenses.map((l): [string, string] => [EYE_LABELS[l.eye], l.value]),
      ['Notes', note],
    ),
  });
  item.eyes = lenses.map((l) => ({ label: EYE_LABELS[l.eye], value: l.value }));
  return item;
}

const EYE_LABELS = { right: 'Right eye (OD)', left: 'Left eye (OS)' } as const;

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

// --- Visits ---

const refTo = (resource: Resource) => `${resource.resourceType}/${resource.id ?? ''}`;

/**
 * A member's visits, each with the procedures done at it and its notes: those the family logged
 * (Encounters with a Boshi visit type) and those from a portal or a file. The Encounter behind a
 * typed-in eye exam is neither: it is listed as a prescription. Mistakes are left out.
 */
export function visitsFrom(
  encounters: Encounter[],
  procedures: Procedure[],
  documents: DocumentReference[],
): SavedVisit[] {
  return encounters
    .filter((e) => e.id && !isMistake(e) && (visitKind(e) ?? !isFamilyEntered(e)))
    .map((encounter) => {
      const ref = refTo(encounter);
      const note = documents.find(
        (d) => !isMistake(d) && d.context?.encounter?.some((r) => r.reference === ref),
      );
      return {
        encounter,
        procedures: procedures.filter((p) => !isMistake(p) && p.encounter?.reference === ref),
        ...(note ? { note } : {}),
      };
    });
}

/**
 * Whether a procedure was logged as part of one of these visits, so it is listed only with it. One
 * from a portal (e.g. surgery) is listed on its own as well.
 */
export function isVisitProcedure(procedure: Procedure, visits: SavedVisit[]): boolean {
  const ref = procedure.encounter?.reference;
  return !!ref && visits.some((v) => visitKind(v.encounter) && refTo(v.encounter) === ref);
}

/** "Office Visit": portals list several types, and only some have words a person would use. */
function portalVisitName(encounter: Encounter): string {
  const types = encounter.type ?? [];
  return (
    types.find((t) => t.text)?.text ??
    types.flatMap((t) => t.coding ?? []).find((c) => c.display)?.display ??
    encounter.class.display ??
    'Visit'
  );
}

/**
 * A visit in plain words. The row shows when, with whom, and why (a doctor visit) or what was
 * done (dental); notes, which can be private (therapy), only ever show in the details. `noted` is
 * what a portal linked to the visit: diagnoses, exams and screenings.
 */
export function visitItem(visit: SavedVisit, noted: readonly string[] = []): RecordItem {
  const { encounter } = visit;
  const kind = visitKind(encounter);
  const title = kind ? VisitTypes[kind].display : portalVisitName(encounter);
  const date = encounter.period?.start;
  const provider = encounter.participant?.find((p) => p.individual?.display)?.individual?.display;
  const done = visit.procedures
    .map((p) => conceptName(p.code))
    .filter(Boolean)
    .join(', ');
  const reason = conceptName(encounter.reasonCode?.[0]);
  return summaryItem(
    encounter,
    withOptional(
      base(encounter, title),
      date,
      line(formatRecordDate(date), provider, reason ?? done),
    ),
    {
      badges: [
        encounter.status === 'cancelled' && { label: 'Cancelled', tone: 'neutral' },
        encounter.status === 'planned' && { label: 'Planned', tone: 'neutral' },
      ],
      inactive: encounter.status === 'cancelled',
      facts: facts(
        ['Visit', title],
        ['Date', formatRecordDate(date)],
        [kind === 'dental' ? 'Dentist or clinic' : 'Seen by', provider],
        ['Reason', reason],
        ['What was done', done],
        ['Noted at this visit', noted.join(', ')],
        ['Notes', noteText(visit.note)],
      ),
    },
  );
}
