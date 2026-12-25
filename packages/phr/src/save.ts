import type { Bundle, BundleEntry } from '@medplum/fhirtypes';
import {
  IMPORT_REF_PREFIX,
  NOT_FROM_PORTAL,
  NOT_IN_FILE,
  type ImportItem,
  type PortalSource,
} from './import.ts';
import { forEachReference } from './references.ts';
import {
  batchTransaction,
  packGroups,
  recordResults,
  resolveBatch,
  writeOrder,
  type ImportState,
  type ResolvedItem,
  type TransactionOptions,
} from './write.ts';

/** What Medplum answers when a record isn't acceptable FHIR, or is too big. */
const REFUSED = [400, 413, 422];
/** Whether an HTTP status means the server won't take a record, not that the server has trouble. */
export const isRefusal = (status: number) => REFUSED.includes(status);

export interface SaveOptions {
  state: ImportState;
  author: TransactionOptions['author'];
  fileName: string;
  portal?: PortalSource;
  newId: () => string;
  /** Sends a transaction. Undefined when the server won't take it as a whole; throws on trouble. */
  send: (transaction: Bundle) => Promise<Bundle | undefined>;
  /** Gets a batch ready to send, e.g. stores its files. Can run again for the same records. */
  prepare: (batch: ResolvedItem[]) => Promise<void>;
  /** The error to stop with when one record failed for another reason than a refusal. */
  errorFor?: (status: number) => Error;
  onProgress?: ((done: number, total: number) => void) | undefined;
}

/** Notes on where records came from aren't counted: they aren't records to the family. */
export interface SaveResult {
  added: number;
  updated: number;
  unchanged: number;
  /** The type of each record the server refused. */
  notSaved: string[];
}

/**
 * Saves records in batches, leaving out only the ones the server refuses. Stopping part-way does
 * no harm: saving the same records again carries on without adding copies.
 */
export async function saveRecords(items: ImportItem[], options: SaveOptions): Promise<SaveResult> {
  const { state, portal, send, onProgress } = options;
  const missing = portal ? NOT_FROM_PORTAL : NOT_IN_FILE;
  const result: SaveResult = { added: 0, updated: 0, unchanged: 0, notSaved: [] };
  /** Keys of new records the server refused: nothing may point to them. */
  const refused = new Set<string>();
  let done = 0;

  /** Puts right what points to a record the server refused in the same transaction. */
  const repair = async (sent: Bundle, reply: Bundle) => {
    const repairs = withoutLostReferences(sent, reply, missing);
    const repaired = repairs && (await send(repairs));
    for (const [i, { resource }] of (repairs?.entry ?? []).entries()) {
      if (resource && !repaired?.entry?.[i]?.response?.status.startsWith('2')) {
        result.notSaved.push(resource.resourceType);
      }
    }
  };

  const save = async (groups: ImportItem[][]): Promise<void> => {
    const resolved = resolveBatch(
      groups.flat().map((item) => withoutRefused(item, refused, missing)),
      state,
      options.newId,
    );
    await options.prepare(resolved);
    const transaction = batchTransaction(resolved, {
      author: options.author,
      now: new Date().toISOString(),
      fileName: options.fileName,
      ...(portal ? { portal } : {}),
    });
    const left = new Set<ResolvedItem>();
    const leaveOut = (r: ResolvedItem) => {
      left.add(r);
      // One that is already in Boshi stays as it was, and can still be pointed to.
      if (r.action === 'create') {
        refused.add(r.item.key);
      }
      if (r.item.resourceType !== 'Provenance') {
        result.notSaved.push(r.item.resourceType);
      }
    };
    if (transaction) {
      const reply = await send(transaction);
      if (reply) {
        await repair(transaction, reply);
        recordResults(resolved, reply, state, (r, status) => {
          if (!isRefusal(status)) {
            throw (
              options.errorFor?.(status) ?? new Error(`The server answered HTTP ${String(status)}`)
            );
          }
          leaveOut(r);
        });
      } else if (groups.length > 1) {
        // Halve it until only what the server won't take is left out: one odd record must not keep
        // the others from coming in.
        const middle = Math.ceil(groups.length / 2);
        await save(groups.slice(0, middle));
        await save(groups.slice(middle));
        return;
      } else {
        resolved.filter((r) => r.action !== 'unchanged').forEach(leaveOut);
      }
    }
    for (const r of resolved) {
      if (!left.has(r) && r.item.resourceType !== 'Provenance') {
        const { action } = r;
        result[action === 'create' ? 'added' : action === 'update' ? 'updated' : 'unchanged'] += 1;
      }
    }
    done += resolved.length;
    onProgress?.(done, items.length);
  };

  onProgress?.(0, items.length);
  for (const groups of packGroups(writeOrder(items))) {
    await save(groups);
  }
  return result;
}

/** The item with references to records the server refused turned into plain text. */
function withoutRefused(item: ImportItem, refused: Set<string>, missing: string): ImportItem {
  if (!item.refs.some((key) => refused.has(key))) {
    return item;
  }
  const resource = structuredClone(item.resource);
  forEachReference(resource, (ref) => {
    if (
      ref.reference?.startsWith(IMPORT_REF_PREFIX) &&
      refused.has(ref.reference.slice(IMPORT_REF_PREFIX.length))
    ) {
      delete ref.reference;
      ref.display ??= missing;
    }
  });
  return { ...item, resource, refs: item.refs.filter((key) => !refused.has(key)) };
}

/**
 * Medplum saves the rest of a transaction when it refuses one record, so what pointed to that one
 * now points to nothing. Gives the changes that put this right; undefined if there are none.
 */
function withoutLostReferences(sent: Bundle, reply: Bundle, missing: string): Bundle | undefined {
  const lost = new Set<string>();
  const places = new Map<string, string>();
  const placeOf = (i: number) =>
    /[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]+/.exec(reply.entry?.[i]?.response?.location ?? '')?.[0];
  const saved = (i: number) => reply.entry?.[i]?.response?.status.startsWith('2') === true;
  for (const [i, { fullUrl }] of (sent.entry ?? []).entries()) {
    const place = placeOf(i);
    if (fullUrl && !saved(i)) {
      lost.add(fullUrl);
    } else if (fullUrl && place) {
      places.set(fullUrl, place);
    }
  }
  const entry = (sent.entry ?? []).flatMap((e, i): BundleEntry[] => {
    const place = placeOf(i) ?? e.request?.url;
    if (!e.resource || !saved(i) || !place) {
      return [];
    }
    const resource = structuredClone(e.resource);
    let repaired = 0;
    forEachReference(resource, (ref) => {
      if (ref.reference && lost.has(ref.reference)) {
        repaired += 1;
        delete ref.reference;
        ref.display ??= missing;
      } else if (ref.reference) {
        ref.reference = places.get(ref.reference) ?? ref.reference;
      }
    });
    if (repaired === 0) {
      return [];
    }
    if (resource.resourceType === 'Provenance' && resource.target.some((t) => t.reference)) {
      resource.target = resource.target.filter((t) => t.reference);
    }
    resource.id = place.split('/')[1] ?? '';
    return [{ resource, request: { method: 'PUT', url: place } }];
  });
  return entry.length > 0 ? { resourceType: 'Bundle', type: 'transaction', entry } : undefined;
}
