/**
 * Anonymous usage data (PRD Key Logic 8, ADR-021): the complete list of what may ever leave a
 * Boshi server, and the shape it is sent in. The web app counts from this list, the accounts
 * service keeps and sends only what is on it, and the relay (services/usage-relay) refuses the
 * rest. Nothing here can hold free text, so a name or a health detail has nowhere to go.
 *
 * When changing what is sent, change with it: website/privacy.html, deploy/README.md, README.md
 * and the plain-words list in apps/web/src/settings/usageData.ts. Deploy the relay first: it
 * refuses a summary with a feature it doesn't know.
 */

/** Everything that is counted. Broad on purpose: never which kind of record, or about whom. */
export const FEATURES = [
  // Opening one of the main pages.
  'page.home',
  'page.summary',
  'page.documents',
  'page.labs-and-logs',
  'page.care-team',
  'page.settings',
  // Adding something, never what.
  'add.summary-record',
  'add.log',
  'add.document',
  'add.care-provider',
  'add.appointment',
  'add.reminder',
  'add.family-member',
  // Using something in Settings.
  'settings.rename-household',
  'settings.invite',
  'settings.new-link',
  'settings.change-access',
  'settings.remove-access',
  'settings.portal-connect',
  'settings.portal-update',
  'settings.portal-nightly',
  'settings.portal-disconnect',
  'settings.export',
  'settings.import',
  'settings.backup',
  'settings.backup-passphrase',
  'settings.switch-household',
] as const;

export type Feature = (typeof FEATURES)[number];

/** JavaScript's own kinds of error. Any other name is sent as "Other", as it could be free text. */
export const ERROR_TYPES = [
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'AggregateError',
  'Other',
] as const;

export type ErrorType = (typeof ERROR_TYPES)[number];

/** An error in the web app: its kind, and where in Boshi's own code it happened. No message. */
export interface ErrorPlace {
  type: ErrorType;
  /** A file of the built app, line and column, like "index-DCJZr7Dw.js:12:3456", or "unknown". */
  place: string;
}

export interface ErrorCount extends ErrorPlace {
  count: number;
}

/** What one household did on one day: all that is ever sent. */
export interface DailySummary {
  format: 1;
  /** A random ID made on the household's own server for this only. */
  household: string;
  /** The day (UTC), like "2026-12-26". */
  day: string;
  boshiVersion: string;
  medplumVersion: string;
  features: Partial<Record<Feature, number>>;
  errors: ErrorCount[];
}

/** What a browser hands its own Boshi server: a few counts at a time. */
export interface UsageCounts {
  features: Partial<Record<Feature, number>>;
  errors: ErrorCount[];
}

export const UNKNOWN_PLACE = 'unknown';
/** Different errors kept per household per day; more than this tells us nothing new. */
export const MAX_ERRORS = 20;
export const MAX_COUNT = 10_000;
/** A summary is a couple of kilobytes at most. */
export const MAX_SUMMARY_BYTES = 8 * 1024;

const PLACE = /^[A-Za-z0-9_-]{1,60}(?:\.min)?\.m?js:\d{1,7}:\d{1,7}$/;
const HOUSEHOLD = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^(?:\d{1,4}\.\d{1,4}\.\d{1,4}|unknown)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnly(value: Fields, keys: readonly string[]): boolean {
  return Object.keys(value).every((k) => keys.includes(k));
}

const isCount = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_COUNT;

const isFeature = (value: string): value is Feature =>
  (FEATURES as readonly string[]).includes(value);

/** The kind and place of an error, from the error itself. Its message is never looked at. */
export function errorPlace(error: unknown): ErrorPlace {
  const name = error instanceof Error ? error.name : '';
  const type = ERROR_TYPES.find((t) => t === name) ?? 'Other';
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  // The first place in a built file of the app, under /assets/; never the address around it.
  const found = /\/assets\/([^/\s?#()]+:\d+:\d+)/.exec(stack)?.[1];
  return { type, place: found && PLACE.test(found) ? found : UNKNOWN_PLACE };
}

/** The counts, if every part is on the list; undefined if anything at all is not. */
export function parseCounts(value: unknown): UsageCounts | undefined {
  if (!isFields(value) || !hasOnly(value, ['features', 'errors'])) {
    return undefined;
  }
  const { features, errors } = value;
  if (!isFields(features) || !Array.isArray(errors) || errors.length > MAX_ERRORS) {
    return undefined;
  }
  const counts: UsageCounts = { features: {}, errors: [] };
  for (const [feature, count] of Object.entries(features)) {
    if (!isFeature(feature) || !isCount(count)) {
      return undefined;
    }
    counts.features[feature] = count;
  }
  for (const error of errors as unknown[]) {
    if (!isFields(error) || !hasOnly(error, ['type', 'place', 'count'])) {
      return undefined;
    }
    const type = ERROR_TYPES.find((t) => t === error.type);
    const { place, count } = error;
    if (
      !type ||
      typeof place !== 'string' ||
      !(place === UNKNOWN_PLACE || PLACE.test(place)) ||
      !isCount(count)
    ) {
      return undefined;
    }
    counts.errors.push({ type, place, count });
  }
  return counts;
}

/** The summary, if every part is as it should be; undefined if anything at all is not. */
export function parseSummary(value: unknown): DailySummary | undefined {
  if (
    !isFields(value) ||
    !hasOnly(value, [
      'format',
      'household',
      'day',
      'boshiVersion',
      'medplumVersion',
      'features',
      'errors',
    ])
  ) {
    return undefined;
  }
  const { format, household, day, boshiVersion, medplumVersion, features, errors } = value;
  const counts = parseCounts({ features, errors });
  if (
    format !== 1 ||
    !counts ||
    !matches(household, HOUSEHOLD) ||
    !matches(day, DAY) ||
    !isRealDay(day) ||
    !matches(boshiVersion, VERSION) ||
    !matches(medplumVersion, VERSION)
  ) {
    return undefined;
  }
  return { format, household, day, boshiVersion, medplumVersion, ...counts };
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function isRealDay(day: string): boolean {
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
}

/** Adds counts to others, within the limits above. */
export function addCounts(to: UsageCounts, more: UsageCounts): UsageCounts {
  const features = { ...to.features };
  for (const feature of FEATURES) {
    const count = more.features[feature];
    if (count) {
      features[feature] = Math.min((features[feature] ?? 0) + count, MAX_COUNT);
    }
  }
  const errors = to.errors.map((e) => ({ ...e }));
  for (const error of more.errors) {
    const same = errors.find((e) => e.type === error.type && e.place === error.place);
    if (same) {
      same.count = Math.min(same.count + error.count, MAX_COUNT);
    } else if (errors.length < MAX_ERRORS) {
      errors.push({ ...error });
    }
  }
  return { features, errors };
}
