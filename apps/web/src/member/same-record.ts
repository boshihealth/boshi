import { isKeptSeparate, localDate } from '@boshi/forms';
import type { CodeableConcept, Dosage, Resource } from '@medplum/fhirtypes';
import { conceptName, describeLens, type RecordItem } from './records.ts';

/*
 * The same thing reported by two sources (ADR-017), e.g. an allergy the family typed in that a
 * portal sends too. The copies show as one entry, the newest, with the others one tap away.
 *
 * Worked out each time a list is shown, not saved: an edit, a removal or a new import can never
 * leave a wrong link behind. Strict on purpose. Showing something twice is a nuisance; folding two
 * different allergies or medicines into one could hide what matters, so any doubt keeps them apart.
 */

/** What is compared to tell whether two records are about the same thing. */
interface Traits {
  source: string;
  /** Lower case, single spaces. */
  name: string;
  /** Code system to the codes the record has in it. */
  codes: Map<string, Set<string>>;
  /** YYYY-MM-DD, or shorter if that is all the source knows. */
  date: string | undefined;
  /** It happened on one day, so without a full date there is no telling. */
  oneDay: boolean;
  /** Over, stopped or not given. */
  past: boolean;
  /** Details that, when both records have them, must be the same. */
  details: Record<string, string | undefined>;
}

/** Text to compare: undefined if there is none. */
const plain = (text: string | undefined) => {
  const result = (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return result === '' ? undefined : result;
};

/** The calendar day shown for a FHIR date or dateTime. */
const day = (value: string | undefined) => (value?.includes('T') ? localDate(value) : value);

/** Says "unknown" or the like, not what the record is about. */
const NOT_A_CODE = /terminology\.hl7\.org\/CodeSystem\/(data-absent-reason|v3-NullFlavor)$/;

function codesOf(concepts: (CodeableConcept | undefined)[]): Map<string, Set<string>> {
  const codes = new Map<string, Set<string>>();
  for (const { system, code } of concepts.flatMap((c) => c?.coding ?? [])) {
    if (system && code && !NOT_A_CODE.test(system)) {
      codes.set(system, (codes.get(system) ?? new Set<string>()).add(code));
    }
  }
  return codes;
}

const doseText = (dosage: Dosage[] | undefined) =>
  plain((dosage ?? []).map((d) => d.text ?? '').join(' '));

type About = Pick<Traits, 'date' | 'oneDay'> & {
  concepts: (CodeableConcept | undefined)[];
  /** When it isn't what the concepts are called. */
  name?: string | undefined;
  details?: Traits['details'];
};

/** What a record is about; undefined for a kind that is never matched. */
function aboutOf(item: RecordItem, r: Resource): About | undefined {
  switch (r.resourceType) {
    case 'AllergyIntolerance':
      return { concepts: [r.code], date: r.onsetDateTime, oneDay: false };
    case 'Condition':
      return {
        concepts: [r.code],
        date: r.onsetDateTime ?? r.onsetPeriod?.start,
        oneDay: false,
      };
    case 'MedicationRequest':
      return {
        concepts: [r.medicationCodeableConcept],
        name: item.title,
        date: r.dosageInstruction?.[0]?.timing?.repeat?.boundsPeriod?.start ?? r.authoredOn,
        oneDay: false,
        details: { dose: doseText(r.dosageInstruction) },
      };
    case 'MedicationStatement':
      return {
        concepts: [r.medicationCodeableConcept],
        name: item.title,
        date: r.effectiveDateTime ?? r.effectivePeriod?.start,
        oneDay: false,
        details: { dose: doseText(r.dosage) },
      };
    case 'Immunization':
      return {
        concepts: [r.vaccineCode],
        date: r.occurrenceDateTime,
        oneDay: true,
        details: { lot: plain(r.lotNumber) },
      };
    case 'Procedure':
      return {
        concepts: [r.code],
        date: r.performedDateTime ?? r.performedPeriod?.start,
        oneDay: true,
      };
    case 'Encounter': {
      const start = r.period?.start;
      const who = r.participant?.find((p) => p.individual?.display)?.individual?.display;
      return {
        concepts: r.type ?? [],
        name: item.title,
        date: start,
        oneDay: true,
        // Two visits of one kind on one day differ in their time.
        details: {
          who: plain(who),
          time: start?.includes('T') ? String(Date.parse(start)) : undefined,
        },
      };
    }
    case 'VisionPrescription':
      return {
        concepts: [],
        name: [
          item.title,
          ...r.lensSpecification.map((l) => `${l.eye} ${describeLens(l)}`).sort(),
        ].join(' '),
        date: r.dateWritten,
        oneDay: true,
      };
    default:
      return undefined;
  }
}

function traitsOf(item: RecordItem): Traits | undefined {
  const { resource } = item;
  if (!resource || isKeptSeparate(resource)) {
    return undefined;
  }
  const about = aboutOf(item, resource);
  const name = plain(about?.name ?? about?.concepts.map(conceptName).find(Boolean));
  // Without a name of its own, there is no telling what it is.
  if (!about || !name || UNNAMED.has(name)) {
    return undefined;
  }
  return {
    source: resource.meta?.source ?? '',
    name,
    codes: codesOf(about.concepts),
    date: day(about.date),
    oneDay: about.oneDay,
    past: item.inactive === true,
    details: about.details ?? {},
  };
}

/** What records.ts calls something that has no name. */
const UNNAMED = new Set(['unnamed medicine', 'visit']);

/** The same code where both use one code system; the same name where they share none. */
function sameThing(a: Traits, b: Traits): boolean {
  const shared = [...a.codes].flatMap(([system, codes]) => {
    const others = b.codes.get(system);
    return others ? [[...codes].some((c) => others.has(c))] : [];
  });
  return shared.length > 0 ? shared.every(Boolean) : a.name === b.name;
}

function sameDate(a: Traits, b: Traits): boolean {
  if (a.oneDay) {
    return a.date?.length === 10 && a.date === b.date;
  }
  // Something that goes on: many sources don't say since when, or only the year.
  return !a.date || !b.date || a.date.startsWith(b.date) || b.date.startsWith(a.date);
}

const sameDetails = (a: Traits, b: Traits) =>
  Object.entries(a.details).every(([key, value]) => {
    const other = b.details[key];
    return !value || !other || value === other;
  });

const isSame = (a: Traits, b: Traits) =>
  // One source listing something twice means it twice.
  a.source !== b.source &&
  a.past === b.past &&
  sameThing(a, b) &&
  sameDate(a, b) &&
  sameDetails(a, b);

/**
 * The items of one Summary section with the copies of the same record as one entry. Only a set in
 * which every copy matches every other becomes one: if A could be B or C, but those two differ,
 * all three stay apart.
 */
export function withoutCopies(items: RecordItem[]): RecordItem[] {
  const traits = items.map(traitsOf);
  const matches = items.map(() => new Set<number>());
  for (const [i, a] of traits.entries()) {
    for (let j = i + 1; a && j < traits.length; j++) {
      const b = traits[j];
      if (b && isSame(a, b)) {
        matches[i]?.add(j);
        matches[j]?.add(i);
      }
    }
  }
  const done = new Set<number>();
  return items.flatMap((item, i): RecordItem[] => {
    if (done.has(i)) {
      return [];
    }
    const set = [i, ...(matches[i] ?? [])];
    const sure = set.every(
      (n) => matches[n]?.size === set.length - 1 && set.every((m) => m === n || matches[n]?.has(m)),
    );
    if (set.length === 1 || !sure) {
      return [item];
    }
    set.forEach((n) => done.add(n));
    return [asOne(set.flatMap((n) => items[n] ?? []))];
  });
}

/** The newest copy the family hasn't hidden, with the others along. */
function asOne(copies: RecordItem[]): RecordItem {
  const saved = (item: RecordItem) => Date.parse(item.updated ?? '') || 0;
  const hidden = (item: RecordItem) => (item.hidden ? 1 : 0);
  const [main, ...others] = [...copies].sort(
    (a, b) => hidden(a) - hidden(b) || saved(b) - saved(a),
  );
  if (!main) {
    throw new Error('No copies.');
  }
  // A warning any source gives must show, e.g. "Severe" when the newest copy doesn't say.
  const badges = [...(main.badges ?? [])];
  for (const badge of others.flatMap((o) => o.badges ?? [])) {
    if (badge.tone === 'attention' && !badges.some((b) => b.label === badge.label)) {
      badges.unshift(badge);
    }
  }
  return {
    ...main,
    copies: others,
    needsReview: copies.some((c) => c.needsReview),
    ...(badges.length > 0 ? { badges } : {}),
  };
}

/** "also reported by Epic (fhir.example.org)": where a copy came from, after the main source. */
export function alsoFrom(copy: RecordItem): string {
  const source = copy.source ?? 'From another source';
  return source.startsWith('From ')
    ? `also reported by ${source.slice('From '.length)}`
    : `also ${source.charAt(0).toLowerCase()}${source.slice(1)}`;
}

/** Every record behind an entry. */
export const recordsOf = (item: RecordItem): Resource[] =>
  [item, ...(item.copies ?? [])].flatMap((i) => i.resource ?? []);
