import type { Bundle, DocumentReference, Resource } from '@medplum/fhirtypes';
import { bestAttachment, documentFrom } from './documents.ts';
import {
  documentItem,
  documentTypeLabel,
  formatRecordDate,
  type RecordFact,
  type RecordItem,
} from './records.ts';

/*
 * Earlier versions of a record (ADR-017), told as what changed and when. Medplum keeps every
 * version; many differ only in things nobody sees here (tags, portal bookkeeping), so versions are
 * compared by what Boshi shows of them.
 */

/** What Boshi shows of one version of a record. */
export interface VersionView {
  facts: RecordFact[];
  /** Says which stored file it had, for documents. Never shown. */
  file?: string | undefined;
}

/** A record as it was from one moment on. */
export interface Snapshot<T> {
  /** When this version was saved. */
  at: string;
  value: T;
}

export interface FactChange {
  label: string;
  /** Missing if it was added. */
  before?: string;
  /** Missing if it was taken away. */
  after?: string;
}

export interface VersionChange<T> {
  at: string;
  facts: FactChange[];
  fileChanged: boolean;
  /** The version this change replaced. */
  before: T;
}

export interface RecordChanges<T> {
  /** Newest first. */
  changes: VersionChange<T>[];
  /** When the first version was saved, if every version was read. */
  firstSaved?: string;
}

/** The most versions read at once. */
export const VERSION_LIMIT = 200;

/** The versions in a history Bundle, oldest first. Deletions have no content, so are left out. */
export function snapshotsOf<T extends Resource>(history: Bundle<T>): Snapshot<T>[] {
  return (history.entry ?? [])
    .flatMap(({ resource }) =>
      resource?.meta?.lastUpdated ? [{ at: resource.meta.lastUpdated, value: resource }] : [],
    )
    .reverse() // Medplum gives the newest first; keep that order for saves in the same instant.
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Whether a history Bundle has every version, or only the newest ones. */
export const isWholeHistory = (history: Bundle) => (history.entry?.length ?? 0) < VERSION_LIMIT;

function compareFacts(before: RecordFact[], after: RecordFact[]): FactChange[] {
  const was = new Map(before.map((f) => [f.label, f.value]));
  const is = new Map(after.map((f) => [f.label, f.value]));
  return [...new Set([...is.keys(), ...was.keys()])].flatMap((label) => {
    const from = was.get(label);
    const to = is.get(label);
    return from === to
      ? []
      : [
          {
            label,
            ...(from === undefined ? {} : { before: from }),
            ...(to === undefined ? {} : { after: to }),
          },
        ];
  });
}

const STATUS = 'Status';

/** What changed between versions, newest change first. `snapshots` are oldest first. */
export function changesOf<T>(
  snapshots: readonly Snapshot<T>[],
  describe: (value: T) => VersionView,
  whole = true,
): RecordChanges<T> {
  const changes: VersionChange<T>[] = [];
  snapshots.forEach(({ at, value }, i) => {
    const previous = snapshots[i - 1];
    if (!previous) {
      return;
    }
    const was = describe(previous.value);
    const is = describe(value);
    let facts = compareFacts(was.facts, is.facts);
    // "Ended Dec 1" only repeats a new end date.
    if (facts.some((f) => f.label === 'End date')) {
      facts = facts.filter((f) => f.label !== STATUS);
    }
    const fileChanged = was.file !== is.file;
    if (facts.length > 0 || fileChanged) {
      changes.unshift({ at, facts, fileChanged, before: previous.value });
    }
  });
  const first = snapshots[0]?.at;
  return { changes, ...(whole && first ? { firstSaved: first } : {}) };
}

/** Badges that say the same as one of the details. */
const REPEATED_BADGE = /^(Severe|High risk|As needed|Until .*)$/;

/** A Summary entry's details, with its badges as a status. */
export function summaryView(item: RecordItem): VersionView {
  const status = (item.badges ?? [])
    .map((b) => b.label)
    .filter((label) => !REPEATED_BADGE.test(label))
    .join(', ');
  return {
    facts: [...(item.facts ?? []), ...(status ? [{ label: STATUS, value: status }] : [])],
  };
}

/** A document's details and which file it has. */
export function documentView(doc: DocumentReference): VersionView {
  const attachment = bestAttachment(doc);
  const item = documentItem(doc);
  const facts: [string, string | undefined][] = [
    ['Title', item.title],
    ['Type', documentTypeLabel(doc.type)],
    ['Date', formatRecordDate(item.date)],
    ['From', documentFrom(doc).join(', ')],
  ];
  return {
    facts: facts.flatMap(([label, value]) => (value ? [{ label, value }] : [])),
    // Links are signed anew each time they are read; only the part before "?" names the file.
    file: attachment?.url?.split('?')[0] ?? attachment?.data,
  };
}

/** Saves this close together are one edit: Medplum stamps each record in a transaction apart. */
const ONE_EDIT_MS = 10_000;

/**
 * Several records' versions as one timeline: which version of each was current after every edit.
 * For an entry made of several records, like a visit with its procedures and notes.
 */
export function mergeSnapshots(
  histories: readonly (readonly Snapshot<Resource>[])[],
): Snapshot<Resource[]>[] {
  const times = histories
    .flat()
    .map((s) => s.at)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  // The last save of each edit.
  const edits = times.filter((at, i) => {
    const next = times[i + 1];
    return next === undefined || Date.parse(next) - Date.parse(at) > ONE_EDIT_MS;
  });
  return edits.map((at) => ({
    at,
    value: histories.flatMap((versions) => {
      const current = versions.filter((v) => Date.parse(v.at) <= Date.parse(at)).at(-1);
      return current ? [current.value] : [];
    }),
  }));
}
