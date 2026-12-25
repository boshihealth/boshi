import {
  attachmentsOf,
  findExisting,
  inTurns,
  isRefusal,
  planImport,
  saveRecords,
  startState,
  staysInline,
  type ParsedFile,
  type ResolvedItem,
} from '@boshi/phr';
import type { Attachment, Patient, Resource } from '@medplum/fhirtypes';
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
  /** Files stored in this run, by portal address: a batch that is retried doesn't store them twice. */
  const stored = new Map<string, string>();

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

  const { notSaved, ...counts } = await saveRecords(plan.items, {
    state,
    author: { type: 'Device', display: 'Boshi connector' },
    fileName: options.portalName,
    portal: source,
    newId: randomUUID,
    prepare: async (batch) => {
      signal?.throwIfAborted();
      await bringFiles(batch);
    },
    send: async (transaction) => {
      try {
        return await session.transaction(transaction);
      } catch (err) {
        if (err instanceof MedplumError && isRefusal(err.status)) {
          return undefined;
        }
        throw err;
      }
    },
    errorFor: (status) => new MedplumError(status),
    onProgress: (done, total) => onProgress?.({ step: 'saving', done, total }),
  });
  Object.assign(result, counts);
  result.problems.push(...notSaved.map((type) => ({ type, reason: 'not-saved' as const })));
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

function unique(problems: SyncProblem[]): SyncProblem[] {
  return [...new Map(problems.map((p) => [`${p.type} ${p.reason}`, p])).values()].sort((a, b) =>
    a.type.localeCompare(b.type),
  );
}
