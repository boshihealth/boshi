import {
  attachmentsOf,
  batchTransaction,
  findExisting,
  forEachReference,
  IMPORT_REF_PREFIX,
  inTurns,
  NOT_FROM_PORTAL,
  planImport,
  recordResults,
  resolveBatch,
  startState,
  staysInline,
  writeOrder,
  type ImportItem,
  type ParsedFile,
  type ResolvedItem,
} from '@boshi/phr';
import type { Attachment, Bundle, BundleEntry, Patient, Resource } from '@medplum/fhirtypes';
import { randomUUID } from 'node:crypto';
import { MedplumError, type HouseholdSession } from './medplum.ts';
import type { ConnectorPlugin, SyncProblem } from './plugin.ts';
import { ReadError, SignInEndedError, type PortalReader } from './portal-reader.ts';

/** How bringing records in went. Counts and record types only: nothing about anyone's health. */
export interface SyncResult {
  added: number;
  updated: number;
  unchanged: number;
  /** Records the portal sent that Boshi doesn't keep, or that weren't clearly about this person. */
  skipped: number;
  problems: SyncProblem[];
  /** The portal's sign-in ended before everything was read. */
  signInEnded: boolean;
}

export interface SyncProgress {
  step: 'reading' | 'saving';
  done?: number;
  total?: number;
}

export interface SyncOptions {
  plugin: ConnectorPlugin;
  portal: PortalReader;
  session: HouseholdSession;
  fhirUrl: string;
  portalName: string;
  portalPatientId: string;
  /** The member's Patient id in Boshi. */
  memberId: string;
  signal?: AbortSignal;
  onProgress?: (progress: SyncProgress) => void;
}

const BATCH_SIZE = 100;
/** What Medplum answers when a record isn't acceptable FHIR, or is too big. */
const REFUSED = [400, 413, 422];

/**
 * Brings one member's records in from a portal: reads them, leaves out what isn't allowed, and
 * saves the rest in batches. Records are recognised by their id in the portal, so doing it again
 * updates them in place and adds no copies, and stopping part-way does no harm.
 */
export async function syncRecords(options: SyncOptions): Promise<SyncResult> {
  const { plugin, portal, session, fhirUrl, portalPatientId, signal, onProgress } = options;
  const memberRef = `Patient/${options.memberId}`;
  onProgress?.({ step: 'reading' });
  const fetched = await plugin.fetchRecords(portal, portalPatientId);
  const allowed = fetched.records.filter((r) => plugin.creates.includes(r.resourceType));
  for (const attachment of allowed.flatMap(attachmentsOf)) {
    // "Binary/abc" would mean a file in Boshi; make clear it is one in the portal.
    const url = attachment.url && portal.within(attachment.url)?.href;
    if (url) {
      attachment.url = url;
    }
  }

  const source = { plugin: plugin.id, origin: fhirUrl };
  const plan = planImport({
    file: asFile(allowed, portalPatientId),
    fileName: options.portalName,
    member: { reference: memberRef },
    portal: source,
  });
  const state = startState(
    await findExisting(plan.items, {
      memberRef,
      search: (type, params) => session.search(type, params),
    }),
  );
  const result: SyncResult = {
    added: 0,
    updated: 0,
    unchanged: 0,
    skipped: fetched.records.length - allowed.length + plan.skipped.length,
    problems: [...fetched.problems],
    signInEnded: fetched.signInEnded,
  };
  /** Keys of new records the server refused: nothing may point to them. */
  const refused = new Set<string>();
  /** Files stored in this run, by portal address: a batch that is retried doesn't store them twice. */
  const stored = new Map<string, string>();
  let done = 0;

  /** The portal's file, stored in Boshi; undefined if it can't be had right now. */
  const bringFile = async (attachment: Attachment): Promise<string | undefined> => {
    const address = attachment.url;
    const known = address && stored.get(address);
    if (known) {
      return known;
    }
    let file;
    if (attachment.data) {
      file = {
        data: Uint8Array.from(Buffer.from(attachment.data, 'base64')),
        contentType: attachment.contentType,
      };
    } else if (address && !result.signInEnded) {
      try {
        file = await portal.file(address, attachment.contentType);
      } catch (err) {
        if (err instanceof SignInEndedError) {
          result.signInEnded = true;
        } else if (!(err instanceof ReadError)) {
          throw err;
        }
      }
    }
    if (!file) {
      return undefined;
    }
    const url = await session.upload(file, memberRef, attachment.title);
    if (address) {
      stored.set(address, url);
    }
    return url;
  };

  const bringFiles = async (resolved: ResolvedItem[]) => {
    await inTurns(resolved, async (r) => {
      const saved = state.existing.get(r.item.key)?.resource;
      const savedFiles = saved ? attachmentsOf(saved) : [];
      const files = attachmentsOf(r.resource);
      const missing = files.some((a, i) => a.url && savedFiles[i] && !hasFile(savedFiles[i]));
      if (r.action === 'unchanged' && !missing) {
        return;
      }
      let all = true;
      for (const [i, attachment] of files.entries()) {
        const fromPortal = attachment.url && portal.within(attachment.url);
        if (attachment.data ? staysInline(attachment) : !fromPortal) {
          continue;
        }
        const url = (await bringFile(attachment)) ?? savedFiles[i]?.url;
        if (url) {
          attachment.url = url;
        } else {
          // Saved without its file: the next time notices, and looks for it again.
          delete attachment.url;
          all = false;
          result.problems.push({ type: r.item.resourceType, reason: 'file-missing' });
        }
        delete attachment.data;
      }
      if (r.action === 'unchanged' && all) {
        r.action = 'update';
      }
    });
  };

  const save = async (groups: ImportItem[][]): Promise<void> => {
    signal?.throwIfAborted();
    const resolved = resolveBatch(
      groups.flat().map((item) => withoutRefused(item, refused)),
      state,
      randomUUID,
    );
    await bringFiles(resolved);
    const transaction = batchTransaction(resolved, {
      author: { type: 'Device', display: 'Boshi connector' },
      now: new Date().toISOString(),
      fileName: options.portalName,
      portal: source,
    });
    const left = new Set<ResolvedItem>();
    const leaveOut = (r: ResolvedItem) => {
      left.add(r);
      // One that is already in Boshi stays as it was, and can still be pointed to.
      if (r.action === 'create') {
        refused.add(r.item.key);
      }
      result.problems.push({ type: r.item.resourceType, reason: 'not-saved' });
    };
    if (transaction) {
      let reply: Bundle | undefined;
      try {
        reply = await session.transaction(transaction);
      } catch (err) {
        if (!(err instanceof MedplumError) || !REFUSED.includes(err.status)) {
          throw err;
        }
        // The server refused the batch as a whole. Halve it until only what it won't take is left
        // out: one odd record must not keep the others from coming in.
        if (groups.length > 1) {
          const middle = Math.ceil(groups.length / 2);
          await save(groups.slice(0, middle));
          await save(groups.slice(middle));
          return;
        }
        resolved.filter((r) => r.action !== 'unchanged').forEach(leaveOut);
      }
      if (reply) {
        const repairs = withoutLostReferences(transaction, reply);
        if (repairs) {
          const repaired = await session.transaction(repairs);
          for (const [i, { resource }] of (repairs.entry ?? []).entries()) {
            // Still points to nothing for now; the next time finds it different and tries again.
            if (resource && !repaired.entry?.[i]?.response?.status.startsWith('2')) {
              result.problems.push({ type: resource.resourceType, reason: 'not-saved' });
            }
          }
        }
        recordResults(resolved, reply, state, (r, status) => {
          if (!REFUSED.includes(status)) {
            throw new MedplumError(status);
          }
          leaveOut(r);
        });
      }
    }
    for (const r of resolved) {
      if (!left.has(r)) {
        const { action } = r;
        result[action === 'create' ? 'added' : action === 'update' ? 'updated' : 'unchanged'] += 1;
      }
    }
    done += resolved.length;
    onProgress?.({ step: 'saving', done, total: plan.items.length });
  };

  onProgress?.({ step: 'saving', done, total: plan.items.length });
  for (const groups of batches(writeOrder(plan.items))) {
    await save(groups);
  }
  result.problems = unique(result.problems);
  return result;
}

/** What the portal sent, in the shape the shared import code reads. */
function asFile(records: Resource[], patientId: string): ParsedFile {
  const patient: Patient = { resourceType: 'Patient', id: patientId };
  const key = (r: Resource) => `${r.resourceType}/${r.id ?? ''}`;
  return {
    entries: [patient, ...records].map((resource) => ({ resource, key: key(resource) })),
    patients: [{ key: key(patient), name: '', resource: patient }],
    unreadLines: [],
  };
}

const hasFile = (attachment: Attachment | undefined) => !!(attachment?.url ?? attachment?.data);

/** The item with references to records the server refused turned into plain text. */
function withoutRefused(item: ImportItem, refused: Set<string>): ImportItem {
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
      ref.display ??= NOT_FROM_PORTAL;
    }
  });
  return { ...item, resource, refs: item.refs.filter((key) => !refused.has(key)) };
}

/**
 * Medplum saves the rest of a transaction when it refuses one record, so what pointed to that one
 * now points to nothing. Gives the changes that put this right; undefined if there are none.
 */
function withoutLostReferences(sent: Bundle, reply: Bundle): Bundle | undefined {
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
        ref.display ??= NOT_FROM_PORTAL;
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

/**
 * Groups packed into batches of about BATCH_SIZE records, still as groups. Records only point to
 * ones in earlier batches (or their own group), so by the time a record is saved it is known
 * whether the server took what it points to.
 */
function batches(groups: ImportItem[][]): ImportItem[][][] {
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
    const packed: ImportItem[][][] = [];
    let size = Infinity;
    for (const group of level) {
      if (size + group.length > BATCH_SIZE) {
        packed.push([]);
        size = 0;
      }
      packed.at(-1)?.push(group);
      size += group.length;
    }
    return packed;
  });
}

function unique(problems: SyncProblem[]): SyncProblem[] {
  return [...new Map(problems.map((p) => [`${p.type} ${p.reason}`, p])).values()].sort((a, b) =>
    a.type.localeCompare(b.type),
  );
}
