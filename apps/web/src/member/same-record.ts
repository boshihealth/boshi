import { SNOMED_SYSTEM } from '@boshi/fhir-model';
import { isKeptSeparate, localDate } from '@boshi/forms';
import type { CodeableConcept, Dosage, Resource } from '@medplum/fhirtypes';
import { isVisitDiagnosis } from './conditions.ts';
import { conceptName, describeLens, isFamilyEntered, type RecordItem } from './records.ts';
import { surelySame } from './surely-same.ts';

/*
 * The same thing reported by two sources (ADR-017), e.g. an allergy the family typed in that a
 * portal sends too. The copies show as one entry, the newest, with the others one tap away.
 *
 * A portal can also list one medicine or condition many times: a medicine for every prescription
 * or refill, a condition for every visit it came up at. Those repeats become one entry first.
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
  /** YYYY-MM-DD, or shorter if that is all the source knows. An entry with repeats has several. */
  dates: (string | undefined)[];
  /** It happened on one day, so without a full date there is no telling. */
  oneDay: boolean;
  /** Over, stopped or not given. */
  past: boolean;
  /** Details that, when both records have them, must be the same. */
  details: Record<string, string | undefined>;
  /** How much and how often, when the source says so in codes: compared instead of the words. */
  schedule: string | undefined;
  /** Of a kind its source lists again and again, e.g. a prescription for every refill. */
  repeats: boolean;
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

/** "1 tablet, 2 times a day" as something to compare; undefined unless all of it is given. */
function scheduleOf(dosage: Dosage[] | undefined): string | undefined {
  const parts = (dosage ?? []).map((d) => {
    const dose = d.doseAndRate?.[0]?.doseQuantity;
    const repeat = d.timing?.repeat;
    if (dose?.value === undefined || !repeat?.frequency || !repeat.period || !repeat.periodUnit) {
      return undefined;
    }
    const asNeeded = d.asNeededBoolean === true || d.asNeededCodeableConcept !== undefined;
    return JSON.stringify([
      dose.value,
      plain(dose.unit ?? dose.code),
      repeat.frequency,
      repeat.frequencyMax,
      repeat.period,
      repeat.periodUnit,
      repeat.when,
      repeat.timeOfDay,
      asNeeded,
    ]);
  });
  return parts.length > 0 && parts.every(Boolean) ? parts.join(' ') : undefined;
}

type About = Pick<Traits, 'oneDay'> & {
  date: string | undefined;
  concepts: (CodeableConcept | undefined)[];
  /** When it isn't what the concepts are called. */
  name?: string | undefined;
  details?: Traits['details'];
  schedule?: string | undefined;
  repeats?: boolean;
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
        repeats: true,
      };
    case 'MedicationRequest':
      return {
        concepts: [r.medicationCodeableConcept],
        name: item.title,
        date: r.dosageInstruction?.[0]?.timing?.repeat?.boundsPeriod?.start ?? r.authoredOn,
        oneDay: false,
        details: { dose: doseText(r.dosageInstruction) },
        schedule: scheduleOf(r.dosageInstruction),
        repeats: true,
      };
    case 'MedicationStatement':
      return {
        concepts: [r.medicationCodeableConcept],
        name: item.title,
        date: r.effectiveDateTime ?? r.effectivePeriod?.start,
        oneDay: false,
        details: { dose: doseText(r.dosage) },
        schedule: scheduleOf(r.dosage),
        repeats: true,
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
  const source = resource.meta?.source ?? '';
  return {
    source,
    name,
    codes: codesOf(about.concepts),
    dates: [day(about.date)],
    oneDay: about.oneDay,
    past: item.inactive === true,
    details: about.details ?? {},
    schedule: about.schedule,
    // What the family typed in twice, they meant to, or can remove.
    repeats: about.repeats === true && source !== '' && !isFamilyEntered(resource),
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

const sameDate = (a: Traits, b: Traits) =>
  a.dates.some((one) =>
    b.dates.some((other) =>
      a.oneDay
        ? one?.length === 10 && one === other
        : // Something that goes on: many sources don't say since when, or only the year.
          !one || !other || one.startsWith(other) || other.startsWith(one),
    ),
  );

const sameDetails = (a: Traits, b: Traits) =>
  a.schedule && b.schedule
    ? a.schedule === b.schedule
    : Object.entries(a.details).every(([key, value]) => {
        const other = b.details[key];
        return !value || !other || value === other;
      });

const sharesSnomedCode = (a: Traits, b: Traits) =>
  [...(a.codes.get(SNOMED_SYSTEM) ?? [])].some((c) => b.codes.get(SNOMED_SYSTEM)?.has(c));

/** The same thing listed again by its source, on whatever date. */
const isRepeat = (a: Traits, b: Traits) =>
  a.repeats &&
  b.repeats &&
  a.source === b.source &&
  a.past === b.past &&
  sameThing(a, b) &&
  // One ICD code can cover several conditions, so under another name only a finer code will do.
  (a.name === b.name || sharesSnomedCode(a, b)) &&
  sameDetails(a, b);

/** The same thing from two sources. */
const isSame = (a: Traits, b: Traits) =>
  a.source !== b.source &&
  a.past === b.past &&
  sameThing(a, b) &&
  sameDate(a, b) &&
  sameDetails(a, b);

/** An item with what to match it by; no traits means it is never matched. */
interface Entry {
  item: RecordItem;
  traits: Traits | undefined;
}

/**
 * One source's repeats of the same thing as one entry. Each joins the first set in which it
 * matches everything, so two doses of one medicine always stay two entries.
 */
function withoutRepeats(items: RecordItem[]): Entry[] {
  const sets: { items: RecordItem[]; traits: Traits[] }[] = [];
  const entries: (Entry | (typeof sets)[number])[] = [];
  for (const item of items) {
    const traits = traitsOf(item);
    if (!traits?.repeats) {
      entries.push({ item, traits });
      continue;
    }
    const set = sets.find((s) => s.traits.every((t) => isRepeat(t, traits)));
    if (set) {
      set.items.push(item);
      set.traits.push(traits);
    } else {
      const started = { items: [item], traits: [traits] };
      sets.push(started);
      entries.push(started);
    }
  }
  return entries.map((entry) => {
    if ('item' in entry) {
      return entry;
    }
    const item = asOne(entry.items, byLatest);
    const main = entry.traits[entry.items.findIndex((i) => i.id === item.id)] ?? entry.traits[0];
    return {
      item,
      traits: main && { ...main, dates: entry.traits.flatMap((t) => t.dates) },
    };
  });
}

/**
 * The items of one Summary section with the copies of the same record as one entry: first one
 * source's repeats, then what several sources report.
 */
export function withoutCopies(items: RecordItem[]): RecordItem[] {
  return surelySame(
    withoutRepeats(items),
    (a, b) => !!a.traits && !!b.traits && isSame(a.traits, b.traits),
  ).map((set) =>
    asOne(
      set.map((e) => e.item),
      byLastSaved,
    ),
  );
}

type Order = (a: RecordItem, b: RecordItem) => number;

const byLastSaved: Order = (a, b) =>
  (Date.parse(b.updated ?? '') || 0) - (Date.parse(a.updated ?? '') || 0);

/** Of repeats, a doctor's list of ongoing problems says it better than a visit; then the latest. */
const byLatest: Order = (a, b) => {
  const atVisit = ({ resource }: RecordItem) =>
    resource?.resourceType === 'Condition' && isVisitDiagnosis(resource) ? 1 : 0;
  const when = (item: RecordItem) => Date.parse(item.date ?? '') || 0;
  return atVisit(a) - atVisit(b) || when(b) - when(a);
};

/** The first copy in order that the family hasn't hidden, with the others along. */
function asOne(entries: RecordItem[], order: Order): RecordItem {
  const hidden = (item: RecordItem) => (item.hidden ? 1 : 0);
  const [main, ...rest] = [...entries].sort((a, b) => hidden(a) - hidden(b) || order(a, b));
  if (!main) {
    throw new Error('No copies.');
  }
  if (rest.length === 0) {
    return main;
  }
  const others = [
    ...(main.copies ?? []),
    // An entry that has copies of its own brings them along.
    ...rest.flatMap(({ copies = [], ...item }): RecordItem[] => [item, ...copies]),
  ];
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
    needsReview: [main, ...others].some((c) => c.needsReview),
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

/** Each other source of an entry, once: "also reported by …". */
export const otherSources = (item: RecordItem): string[] => [
  ...new Set((item.copies ?? []).filter((c) => c.source !== item.source).map(alsoFrom)),
];

/** Every record behind an entry. */
export const recordsOf = (item: RecordItem): Resource[] =>
  [item, ...(item.copies ?? [])].flatMap((i) => i.resource ?? []);
