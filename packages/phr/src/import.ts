import {
  isSourceIdSystem,
  originHash,
  parseSourceUri,
  SOURCE_UPDATED_EXTENSION_URL,
  sourceIdSystem,
  sourceUri,
} from '@boshi/fhir-model';
import type { Attachment, Identifier, Patient, Reference, Resource } from '@medplum/fhirtypes';
import type { ParsedFile, SourceEntry } from './parse.ts';
import { EntryIndex, forEachReference, referencedType } from './references.ts';
import { attachmentsOf, isMemberRecordType, isSharedRecordType, portableMeta } from './types.ts';

/** A reference to another record in the same file, written as this until the target's id is known. */
export const IMPORT_REF_PREFIX = 'urn:boshi-import:';

/** What a reference that leaves the file (or points to someone else) is left showing. */
export const NOT_IN_FILE = 'Not in the imported file';
export const NOT_FROM_PORTAL = 'Not included by the portal';

/** A connected source that Boshi reads itself, as opposed to a file someone chose. */
export interface PortalSource {
  /** The connector plugin, e.g. "epic". */
  plugin: string;
  /** The portal's FHIR address, which its record ids belong to. */
  origin: string;
}

export interface ImportItem {
  /** The record's key in the file (see {@link SourceEntry.key}). */
  key: string;
  resourceType: string;
  /**
   * The record to write: cleaned, with `meta.source` and a source-ID identifier set, the member's
   * references pointing to the member, and references to other records in the file written as
   * `urn:boshi-import:<key>` until their ids are known.
   */
  resource: Resource;
  /** Keys of the other records in the file this one points to. */
  refs: string[];
  /** The identifier that finds this record again on a later import, if it has one. */
  match?: { system: string; value: string };
  /** When the source last changed this record (its `meta.lastUpdated` in the file), if it says. */
  sourceUpdated?: string;
}

export interface ImportPlan {
  items: ImportItem[];
  /** Records left out, by type, with why. */
  skipped: { type: string; reason: 'not-health-record' | 'someone-else' | 'not-linked' }[];
}

export interface PlanOptions {
  file: ParsedFile;
  /** Which person in the file the records are for (a SourcePatient key); needed if it has several. */
  sourcePatient?: string;
  /** The member the records are added to. */
  member: Reference<Patient>;
  /** The file's name (or the portal's), kept as where imported records came from. */
  fileName: string;
  /**
   * Set when the records come straight from a portal. Then what a record says about its own
   * source is not believed (a portal can't pass one off as added by the family), and only records
   * that name the member as whom they are about come in.
   */
  portal?: PortalSource;
}

/**
 * Works out what to write for one member from a parsed file. Pure: no I/O.
 *
 * - Only health records are written (see `MEMBER_RECORD_TYPES`); shared records (providers,
 *   clinics, medicines) only when one of the member's records points to them; Provenance only
 *   for records written. Patients are never written: the member already exists.
 * - Records keep where they came from when it is a Boshi source (so a Boshi export moves to
 *   another household as it was); anything else is marked as imported from this file.
 * - Each record gets a source-ID identifier (its id in the file, under a system unique to the
 *   file's origin and the person), so importing the same or a newer file again updates records
 *   in place instead of adding copies. A record that already has a Boshi source ID keeps it.
 */
export function planImport({
  file,
  sourcePatient,
  member,
  fileName,
  portal,
}: PlanOptions): ImportPlan {
  const chosen = sourcePatient ?? (file.patients.length === 1 ? file.patients[0]?.key : undefined);
  if (file.patients.length > 1 && !file.patients.some((p) => p.key === chosen)) {
    throw new Error('Choose whose records to import: the file has several people.');
  }
  const index = new EntryIndex(file.entries);
  const patientKeys = new Set(file.patients.map((p) => p.key));
  const chosenEntry = file.entries.find((e) => e.key === chosen);
  const origin = [
    file.source ?? '',
    chosenEntry ? personKey(chosenEntry) : `file:${fileName}`,
  ].join('|');
  const ids: SourceIds = portal
    ? { plugin: portal.plugin, hash: originHash(portal.origin), keepExisting: false }
    : { plugin: 'file-import', hash: originHash(origin), keepExisting: true };
  const skipped: ImportPlan['skipped'] = [];

  /** Whom a reference names: the member, someone else in the file, or a record (its key). */
  const classify = (
    ref: Reference,
  ): { kind: 'member' | 'other-person' | 'outside' } | { kind: 'record'; key: string } => {
    const target = index.find(ref.reference);
    if (target) {
      if (target.resource.resourceType === 'Patient') {
        return { kind: target.key === chosen ? 'member' : 'other-person' };
      }
      return { kind: 'record', key: target.key };
    }
    // A file with no people in it: any patient it names is the member.
    if (patientKeys.size === 0 && referencedType(ref) === 'Patient') {
      return { kind: 'member' };
    }
    return { kind: 'outside' };
  };

  // Which records belong to the member: member records that point to them (or to no one).
  const included = new Set<string>();
  for (const entry of file.entries) {
    const type = entry.resource.resourceType;
    if (
      ['Patient', 'Provenance', 'Binary', 'Composition'].includes(type) ||
      isSharedRecordType(type)
    ) {
      continue;
    }
    if (!isMemberRecordType(type)) {
      skipped.push({ type, reason: 'not-health-record' });
      continue;
    }
    const kinds = new Set<string>();
    forEachReference(entry.resource, (ref) => {
      kinds.add(classify(ref).kind);
    });
    const about = portal && subjectOf(entry.resource);
    if (
      portal
        ? !kinds.has('member') || (about && classify(about).kind !== 'member')
        : kinds.has('other-person') && !kinds.has('member')
    ) {
      skipped.push({ type, reason: 'someone-else' });
    } else {
      included.add(entry.key);
    }
  }

  // Shared records they point to (and what those point to), then roles of included providers.
  const byKey = new Map(file.entries.map((e) => [e.key, e]));
  const addShared = () => {
    const queue = [...included];
    while (queue.length > 0) {
      const entry = byKey.get(queue.pop() ?? '');
      forEachReference(entry?.resource, (ref) => {
        const target = classify(ref);
        if (target.kind !== 'record' || included.has(target.key)) {
          return;
        }
        const type = byKey.get(target.key)?.resource.resourceType ?? '';
        if (isSharedRecordType(type)) {
          included.add(target.key);
          queue.push(target.key);
        }
      });
    }
  };
  addShared();
  for (const entry of file.entries) {
    if (entry.resource.resourceType === 'PractitionerRole' && !included.has(entry.key)) {
      forEachReference(entry.resource.practitioner, (ref) => {
        const target = classify(ref);
        if (target.kind === 'record' && included.has(target.key)) {
          included.add(entry.key);
        }
      });
    }
  }
  addShared();
  for (const entry of file.entries) {
    if (isSharedRecordType(entry.resource.resourceType) && !included.has(entry.key)) {
      skipped.push({ type: entry.resource.resourceType, reason: 'not-linked' });
    }
  }

  // Provenance for included records, with only those targets.
  const provenance = new Map<string, Reference[]>();
  for (const entry of file.entries) {
    if (entry.resource.resourceType !== 'Provenance') {
      continue;
    }
    const targets = ((entry.resource.target as Reference[] | undefined) ?? []).filter((t) => {
      const target = classify(t);
      return target.kind === 'record' && included.has(target.key);
    });
    if (targets.length > 0) {
      included.add(entry.key);
      provenance.set(entry.key, targets);
    } else {
      skipped.push({ type: 'Provenance', reason: 'not-linked' });
    }
  }

  const items = file.entries
    .filter((e) => included.has(e.key))
    .map((entry): ImportItem => {
      const resource = structuredClone(entry.resource);
      const targets = provenance.get(entry.key);
      if (targets && resource.resourceType === 'Provenance') {
        resource.target = structuredClone(targets);
      }
      const refs = new Set<string>();
      forEachReference(resource, (ref) => {
        const target = classify(ref);
        if (target.kind === 'member') {
          ref.reference = member.reference;
        } else if (target.kind === 'record' && included.has(target.key)) {
          ref.reference = `${IMPORT_REF_PREFIX}${target.key}`;
          refs.add(target.key);
        } else if (!keepsPointing(ref, target.kind)) {
          // Someone else, or a record that isn't coming in: keep what the reference says, not
          // where it points, so it can never point at an unrelated record in this household.
          delete ref.reference;
          ref.display ??= portal ? NOT_FROM_PORTAL : NOT_IN_FILE;
        }
      });
      for (const attachment of attachmentsOf(resource)) {
        bringFile(attachment, index);
      }
      const sourceUpdated = entry.resource.meta?.lastUpdated;
      const match = identify(resource, entry, ids, sourceUpdated);
      clean(resource, fileName, portal);
      return {
        key: entry.key,
        resourceType: resource.resourceType,
        resource,
        refs: [...refs],
        ...(match ? { match } : {}),
        ...(sourceUpdated ? { sourceUpdated } : {}),
      };
    });
  return { items, skipped };
}

/**
 * Whether a reference that doesn't lead to a record coming in stays as it is: only a contained
 * record ("#…") or a full web address of another server, which mean the same anywhere.
 */
function keepsPointing(ref: Reference, kind: string): boolean {
  return kind === 'outside' && /^(#|https?:\/\/)/.test(ref.reference ?? '');
}

/**
 * Puts an attachment's file inside it when the export kept files as Binary records. A link that
 * only made sense on the source's server is dropped, so it can't point at a file here.
 */
function bringFile(attachment: Attachment, index: EntryIndex): void {
  if (attachment.data || !attachment.url) {
    return;
  }
  const binary = index.find(attachment.url)?.resource;
  if (binary?.resourceType === 'Binary' && binary.data) {
    attachment.data = binary.data;
    attachment.contentType ??= binary.contentType;
    delete attachment.url;
  } else if (!/^https?:\/\//.test(attachment.url)) {
    delete attachment.url;
  }
}

/** A person's lasting key in a file: their id, else their first identifier, else the entry key. */
function personKey(entry: SourceEntry): string {
  const patient = entry.resource as Patient;
  const identifier = patient.identifier?.[0];
  return patient.id
    ? `Patient/${patient.id}`
    : identifier?.value
      ? `${identifier.system ?? ''}|${identifier.value}`
      : entry.key;
}

interface SourceIds {
  plugin: string;
  /** Keeps two sources' ids apart. */
  hash: string;
  /** Whether a Boshi source ID already on a record is believed. */
  keepExisting: boolean;
}

/** Whom a record is about, under whichever name its type uses. */
function subjectOf(resource: Resource): Reference | undefined {
  const r = resource as Partial<Record<'subject' | 'patient' | 'beneficiary' | 'for', Reference>>;
  return r.subject ?? r.patient ?? r.beneficiary ?? r.for;
}

/** Types whose `identifier` is a single Identifier, not a list. */
const SINGLE_IDENTIFIER = new Set(['QuestionnaireResponse', 'Composition', 'Bundle']);
/** Types with no `identifier` at all. */
const NO_IDENTIFIER = new Set(['Provenance']);

/**
 * The identifier this record is found by on a later import: a Boshi source ID it already has,
 * else one made from its id in the file (added to the record). Records without an id get none.
 */
function identify(
  resource: Resource,
  entry: SourceEntry,
  ids: SourceIds,
  sourceUpdated: string | undefined,
): { system: string; value: string } | undefined {
  const type = resource.resourceType;
  if (NO_IDENTIFIER.has(type)) {
    return undefined;
  }
  const holder = resource as { identifier?: Identifier | Identifier[] };
  const all = holder.identifier === undefined ? [] : [holder.identifier].flat();
  const list = ids.keepExisting ? all : all.filter((i) => !isSourceIdSystem(i.system));
  const existing = list.find((i) => isSourceIdSystem(i.system) && i.value);
  if (existing?.system && existing.value) {
    markSourceUpdated(existing, sourceUpdated);
    return { system: existing.system, value: existing.value };
  }
  const id = entry.resource.id;
  if (!id) {
    return undefined;
  }
  const ours: Identifier & { system: string; value: string } = {
    system: sourceIdSystem(ids.plugin, ids.hash, type),
    value: id,
  };
  markSourceUpdated(ours, sourceUpdated);
  if (SINGLE_IDENTIFIER.has(type)) {
    if (holder.identifier !== undefined) {
      return undefined;
    }
    holder.identifier = ours;
  } else {
    holder.identifier = [...list, ours];
  }
  return { system: ours.system, value: ours.value };
}

/** Notes on a source ID when its source last changed the record. */
function markSourceUpdated(identifier: Identifier, sourceUpdated: string | undefined): void {
  const others = (identifier.extension ?? []).filter((e) => e.url !== SOURCE_UPDATED_EXTENSION_URL);
  const extension = [
    ...others,
    ...(sourceUpdated ? [{ url: SOURCE_UPDATED_EXTENSION_URL, valueInstant: sourceUpdated }] : []),
  ];
  if (extension.length > 0) {
    identifier.extension = extension;
  } else {
    delete identifier.extension;
  }
}

/** Drops the id and Medplum's own meta, and records where the record came from. */
function clean(resource: Resource, fileName: string, portal: PortalSource | undefined): void {
  delete resource.id;
  if (portal) {
    // Not its tags either: Boshi's own (e.g. hidden) are for the family to set.
    const meta = portableMeta(resource.meta, ['profile', 'security']);
    resource.meta = { ...meta, source: sourceUri(portal.plugin, portal.origin) };
    return;
  }
  const meta = portableMeta(resource.meta, ['source', 'profile', 'security', 'tag']) ?? {};
  if (!parseSourceUri(meta.source ?? '')) {
    meta.source = sourceUri('file-import', fileName);
  }
  resource.meta = meta;
}
