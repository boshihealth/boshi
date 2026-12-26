import { parseSourceUri, SOURCE_UPDATED_EXTENSION_URL, sourceUri } from '@boshi/fhir-model';
import type {
  Attachment,
  Bundle,
  BundleEntry,
  Coding,
  Extension,
  Identifier,
  Provenance,
  Reference,
  Resource,
} from '@medplum/fhirtypes';
import { IMPORT_REF_PREFIX, type ImportItem, type PortalSource } from './import.ts';
import { forEachReference } from './references.ts';
import { attachmentsOf } from './types.ts';

/** A record already in the household that an item in the file is a copy of. */
export interface ExistingMatch {
  resource: Resource;
  /** How it was found: by its source ID, or by its own id (the file came from this household). */
  by: 'source-id' | 'id';
}

/** What is known while an import runs: where each record in the file ended up. */
export interface ImportState {
  existing: Map<string, ExistingMatch>;
  /** "Type/id" of each record in the household, by its key in the file. */
  known: Map<string, string>;
  /** Keys of the records this import added. */
  created: Set<string>;
}

export function startState(existing: Map<string, ExistingMatch>): ImportState {
  const known = new Map(
    [...existing].map(([key, { resource }]) => [
      key,
      `${resource.resourceType}/${resource.id ?? ''}`,
    ]),
  );
  return { existing, known, created: new Set() };
}

/**
 * The items in groups to write one after another, so a record is never written before those it
 * points to. Records that point to each other (e.g. a visit and its diagnosis) share a group and
 * must go in one transaction. (Tarjan's strongly connected components.)
 */
export function writeOrder(items: ImportItem[]): ImportItem[][] {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: ImportItem[] = [];
  const groups: ImportItem[][] = [];

  const visit = (item: ImportItem) => {
    const n = order.size;
    order.set(item.key, n);
    low.set(item.key, n);
    stack.push(item);
    onStack.add(item.key);
    for (const key of item.refs) {
      const next = byKey.get(key);
      if (!next) {
        continue;
      }
      if (!order.has(key)) {
        visit(next);
        low.set(item.key, Math.min(low.get(item.key) ?? n, low.get(key) ?? n));
      } else if (onStack.has(key)) {
        low.set(item.key, Math.min(low.get(item.key) ?? n, order.get(key) ?? n));
      }
    }
    if (low.get(item.key) === n) {
      const group = stack.splice(stack.indexOf(item));
      for (const member of group) {
        onStack.delete(member.key);
      }
      groups.push(group);
    }
  };
  for (const item of items) {
    if (!order.has(item.key)) {
      visit(item);
    }
  }
  return groups;
}

/**
 * Packs groups into batches of about `size` records, still as groups. Records only point to ones in
 * earlier batches (or their own group), so by the time a record is saved it is known whether the
 * server took what it points to.
 */
export function packGroups(groups: ImportItem[][], size = 100): ImportItem[][][] {
  const levels: ImportItem[][][] = [];
  const levelOf = new Map<string, number>();
  for (const group of groups) {
    const level = Math.max(
      0,
      ...group.flatMap((item) => item.refs.map((key) => (levelOf.get(key) ?? -1) + 1)),
    );
    group.forEach((item) => levelOf.set(item.key, level));
    (levels[level] ??= []).push(group);
  }
  return levels.flatMap((level) => {
    const batches: ImportItem[][][] = [];
    let used = Infinity;
    for (const group of level) {
      if (used + group.length > size) {
        batches.push([]);
        used = 0;
      }
      batches.at(-1)?.push(group);
      used += group.length;
    }
    return batches;
  });
}

export type ImportAction = 'create' | 'update' | 'unchanged';

export interface ResolvedItem {
  item: ImportItem;
  action: ImportAction;
  /** The record as it will be written, with every reference pointing where it should. */
  resource: Resource;
  /** A new record's temporary id in the transaction. */
  fullUrl?: string;
}

/** Decides what to do with each record of a batch, and points its references to the real records. */
export function resolveBatch(
  batch: ImportItem[],
  state: ImportState,
  newId: () => string,
): ResolvedItem[] {
  const added = new Map<string, string>();
  for (const item of batch) {
    if (item.resourceType !== 'Provenance' && !state.existing.has(item.key)) {
      added.set(item.key, `urn:uuid:${newId()}`);
    }
  }
  return batch.map((item): ResolvedItem => {
    const resource = structuredClone(item.resource);
    forEachReference(resource, (ref) => {
      if (ref.reference?.startsWith(IMPORT_REF_PREFIX)) {
        const key = ref.reference.slice(IMPORT_REF_PREFIX.length);
        const target = state.known.get(key) ?? added.get(key);
        if (!target) {
          throw new Error(`A record was written before the one it points to: ${key}`);
        }
        ref.reference = target;
      }
    });
    if (item.resourceType === 'Provenance') {
      // Has no identifier to find it by: comes in only along with a record it is about.
      const isNew = item.refs.some((key) => added.has(key) || state.created.has(key));
      return isNew
        ? { item, action: 'create', resource, fullUrl: `urn:uuid:${newId()}` }
        : { item, action: 'unchanged', resource };
    }
    const match = state.existing.get(item.key);
    if (!match) {
      return { item, action: 'create', resource, fullUrl: added.get(item.key) ?? '' };
    }
    const candidate = asUpdate(resource, match.resource);
    return {
      item,
      action: hasNews(item, candidate, match) ? 'update' : 'unchanged',
      resource: candidate,
    };
  });
}

/** The incoming record as a new version of the saved one, keeping tags set here (e.g. hidden). */
function asUpdate(incoming: Resource, saved: Resource): Resource {
  const tags = new Map<string, Coding>();
  for (const tag of [...(saved.meta?.tag ?? []), ...(incoming.meta?.tag ?? [])]) {
    tags.set(`${tag.system ?? ''}|${tag.code ?? ''}`, tag);
  }
  const meta = { ...incoming.meta, ...(tags.size > 0 ? { tag: [...tags.values()] } : {}) };
  return { ...incoming, id: saved.id, meta };
}

/**
 * Whether the file has something newer than what is saved. What the family did here wins: a
 * record they removed stays removed, and one they can edit only changes if the source changed it
 * after the last import.
 */
function hasNews(item: ImportItem, candidate: Resource, match: ExistingMatch): boolean {
  const saved = match.resource;
  if (match.by === 'id' || (saved as { status?: string }).status === 'entered-in-error') {
    return false;
  }
  const lastSeen = item.match && sourceUpdatedOf(saved, item.match.system);
  if (item.sourceUpdated && lastSeen) {
    if (Date.parse(item.sourceUpdated) <= Date.parse(lastSeen)) {
      return false;
    }
  } else if (parseSourceUri(saved.meta?.source ?? '')?.plugin === 'manual') {
    return false;
  }
  return fingerprint(candidate) !== fingerprint(saved);
}

function sourceUpdatedOf(resource: Resource, system: string): string | undefined {
  const { identifier } = resource as { identifier?: Identifier | Identifier[] };
  return [identifier ?? []]
    .flat()
    .find((i) => i.system === system)
    ?.extension?.find((e) => e.url === SOURCE_UPDATED_EXTENSION_URL)?.valueInstant;
}

/** Short typed notes stay inside their record; every other file is stored on its own. */
export function staysInline(attachment: Attachment): boolean {
  return (
    attachment.contentType?.startsWith('text/plain') === true &&
    (attachment.data?.length ?? Infinity) <= 100_000
  );
}

/** A record's content as text, without what differs between two copies of the same thing. */
function fingerprint(resource: Resource): string {
  const copy = structuredClone(resource);
  for (const a of attachmentsOf(copy)) {
    delete a.url;
    delete a.hash;
    delete a.size;
    if (!staysInline(a)) {
      delete a.data;
    }
  }
  const { source, profile, tag } = copy.meta ?? {};
  const tags = (tag ?? []).map((t) => `${t.system ?? ''}|${t.code ?? ''}`).sort();
  return stable({ ...copy, id: undefined, meta: { source, profile, tags } });
}

/** Whether someone takes a medicine as prescribed, and when that was said. */
const ADHERENCE_EXTENSION_URL =
  'http://hl7.org/fhir/us/core/StructureDefinition/us-core-medication-adherence';

/**
 * JSON with keys in a fixed order, ignoring when the source last changed the record. Also ignores
 * when medication adherence was noted: Epic puts the time of the request there, so the record would
 * look changed every time.
 */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      return v;
    }
    const record = v as Record<string, unknown>;
    if (record.url === ADHERENCE_EXTENSION_URL && Array.isArray(record.extension)) {
      const parts = record.extension as Extension[];
      return { url: record.url, extension: parts.filter((e) => e.url !== 'dateAsserted') };
    }
    return record.url === SOURCE_UPDATED_EXTENSION_URL
      ? { url: record.url }
      : Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

export interface TransactionOptions {
  /** Who is importing (the signed-in parent's profile). */
  author: Provenance['agent'][number]['who'];
  now: string;
  fileName: string;
  /** Set when the records come straight from a portal; `author` is then the connector. */
  portal?: PortalSource;
}

/**
 * One transaction for the batch's new and changed records, plus a Provenance for each kind of
 * change naming who imported them and from which file. Undefined when there is nothing to write.
 */
export function batchTransaction(
  resolved: ResolvedItem[],
  options: TransactionOptions,
): Bundle | undefined {
  const writes = resolved.filter((r) => r.action !== 'unchanged');
  if (writes.length === 0) {
    return undefined;
  }
  const entry = writes.map((r): BundleEntry => {
    const type = r.resource.resourceType;
    return r.action === 'create'
      ? {
          ...(r.fullUrl ? { fullUrl: r.fullUrl } : {}),
          resource: r.resource,
          request: { method: 'POST', url: type },
        }
      : { resource: r.resource, request: { method: 'PUT', url: `${type}/${r.resource.id ?? ''}` } };
  });
  const about = (action: ImportAction): Reference[] =>
    writes
      .filter((r) => r.action === action && r.resource.resourceType !== 'Provenance')
      .map((r) => ({
        reference: r.fullUrl ?? `${r.resource.resourceType}/${r.resource.id ?? ''}`,
      }));
  return {
    resourceType: 'Bundle',
    type: 'transaction',
    entry: [
      ...entry,
      ...importProvenance(about('create'), { code: 'CREATE', display: 'create' }, options),
      ...importProvenance(about('update'), { code: 'UPDATE', display: 'revise' }, options),
    ],
  };
}

function importProvenance(
  target: Reference[],
  activity: { code: string; display: string },
  { author, now, fileName, portal }: TransactionOptions,
): BundleEntry[] {
  if (target.length === 0) {
    return [];
  }
  const terminology = 'http://terminology.hl7.org/CodeSystem';
  const resource: Provenance = {
    resourceType: 'Provenance',
    meta: {
      source: portal ? sourceUri(portal.plugin, portal.origin) : sourceUri('file-import', fileName),
    },
    target,
    recorded: now,
    activity: { coding: [{ system: `${terminology}/v3-DataOperation`, ...activity }] },
    agent: [
      {
        type: {
          coding: [
            {
              system: `${terminology}/provenance-participant-type`,
              ...(portal
                ? { code: 'assembler', display: 'Assembler' }
                : { code: 'enterer', display: 'Enterer' }),
            },
          ],
        },
        who: author,
      },
    ],
    entity: [{ role: 'source', what: { display: fileName } }],
  };
  return [{ resource, request: { method: 'POST', url: 'Provenance' } }];
}

/**
 * Notes where a batch's new records ended up, from the server's reply to its transaction. Medplum
 * can refuse single records and still save the others: `onRefused` hears of each of those. Without
 * it, a refused record is an error.
 */
export function recordResults(
  resolved: ResolvedItem[],
  reply: Bundle,
  state: ImportState,
  onRefused?: (refused: ResolvedItem, status: number) => void,
): void {
  resolved
    .filter((r) => r.action !== 'unchanged')
    .forEach((r, i) => {
      const response = reply.entry?.[i]?.response;
      if (!response?.status.startsWith('2')) {
        if (response && onRefused) {
          onRefused(r, parseInt(response.status, 10));
          return;
        }
        throw new Error(`The server didn't save a ${r.item.resourceType}.`);
      }
      if (r.action === 'create') {
        const saved = /([A-Z][A-Za-z]+\/[A-Za-z0-9\-.]+)(\/_history\/.*)?$/.exec(
          response.location ?? '',
        )?.[1];
        if (!saved) {
          throw new Error(`The server didn't say where it saved a ${r.item.resourceType}.`);
        }
        state.known.set(r.item.key, saved);
        state.created.add(r.item.key);
      }
    });
}
