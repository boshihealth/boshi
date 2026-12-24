import { newUuid } from '@boshi/forms';
import {
  attachmentsOf,
  batchTransaction,
  forEachReference,
  isSharedRecordType,
  packGroups,
  planImport,
  recordResults,
  resolveBatch,
  startState,
  staysInline,
  writeOrder,
  type ExistingMatch,
  type ImportItem,
  type ParsedFile,
} from '@boshi/phr';
import { createReference, type MedplumClient } from '@medplum/core';
import type { Identifier, Patient, Resource, ResourceType } from '@medplum/fhirtypes';
import { base64ToBlob, chunks, inTurns } from './files.ts';

const fresh = { cache: 'no-cache' as const };

export interface ImportCounts {
  added: number;
  updated: number;
  unchanged: number;
  /** Records in the file that weren't brought in. */
  skipped: number;
}

export interface ImportRequest {
  file: ParsedFile;
  fileName: string;
  /** Whose records in the file (a SourcePatient key), when it has any people. */
  sourcePatient?: string | undefined;
  member: Patient;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Brings a file's records in for one member, as the signed-in person. Saved in batches, each all
 * or nothing; if one fails, importing the file again carries on without adding copies.
 */
export async function importRecords(
  medplum: MedplumClient,
  { file, fileName, sourcePatient, member, onProgress }: ImportRequest,
): Promise<ImportCounts> {
  const profile = medplum.getProfile();
  if (!profile) {
    throw new Error('Sign in again to import records.');
  }
  const memberRef = `Patient/${member.id ?? ''}`;
  const plan = planImport({
    file,
    fileName,
    member: { reference: memberRef },
    ...(sourcePatient ? { sourcePatient } : {}),
  });
  const chosen = file.patients.find((p) => p.key === sourcePatient) ?? file.patients[0];
  const cameFromHere = member.id !== undefined && chosen?.resource.id === member.id;
  const state = startState(await findExisting(medplum, plan.items, file, memberRef, cameFromHere));

  const counts: ImportCounts = { added: 0, updated: 0, unchanged: 0, skipped: plan.skipped.length };
  let done = 0;
  onProgress?.(0, plan.items.length);
  for (const batch of packGroups(writeOrder(plan.items))) {
    const resolved = resolveBatch(batch, state, newUuid);
    const files = resolved
      .filter((r) => r.action !== 'unchanged')
      .flatMap((r) => attachmentsOf(r.resource))
      .filter((a) => a.data && !staysInline(a));
    await inTurns(files, async (attachment) => {
      const contentType = attachment.contentType ?? 'application/octet-stream';
      const stored = await medplum.createAttachment({
        data: base64ToBlob(attachment.data ?? '', contentType),
        contentType,
        securityContext: createReference(member),
        ...(attachment.title ? { filename: attachment.title } : {}),
      });
      if (!stored.url) {
        throw new Error("A file couldn't be stored.");
      }
      attachment.url = stored.url;
      delete attachment.data;
    });
    const transaction = batchTransaction(resolved, {
      author: createReference(profile),
      now: new Date().toISOString(),
      fileName,
    });
    if (transaction) {
      recordResults(resolved, await medplum.executeBatch(transaction), state);
    }
    for (const { item, action } of resolved) {
      // Notes on where records came from aren't records to the family.
      if (item.resourceType !== 'Provenance') {
        counts[action === 'create' ? 'added' : action === 'update' ? 'updated' : 'unchanged'] += 1;
      }
    }
    done += batch.length;
    onProgress?.(done, plan.items.length);
  }
  medplum.invalidateAll();
  return counts;
}

/**
 * The household's own copies of the file's records: by source ID from an earlier import, or by id
 * when the file was exported from this member. A match on another member's record is ignored, so
 * a file imported for the wrong person can never change someone else's records.
 */
async function findExisting(
  medplum: MedplumClient,
  items: ImportItem[],
  file: ParsedFile,
  memberRef: string,
  cameFromHere: boolean,
): Promise<Map<string, ExistingMatch>> {
  const found = new Map<string, ExistingMatch>();
  const belongs = (r: Resource) => {
    const refs = new Set<string | undefined>();
    forEachReference(r, (ref) => {
      refs.add(ref.reference);
    });
    return isSharedRecordType(r.resourceType) || refs.has(memberRef);
  };
  const byType = new Map<ResourceType, ImportItem[]>();
  for (const item of items) {
    if (item.resourceType !== 'Provenance') {
      const type = item.resourceType as ResourceType;
      byType.set(type, [...(byType.get(type) ?? []), item]);
    }
  }
  const fileIds = new Map(file.entries.map((e) => [e.key, e.resource.id]));

  for (const [type, ofType] of byType) {
    const withMatch = ofType.filter((i) => i.match);
    await inTurns(chunks(withMatch, 20), async (some) => {
      const identifier = some.map((i) => token(i.match)).join(',');
      const saved = await medplum.searchResources(type, { identifier, _count: '500' }, fresh);
      for (const item of some) {
        const resource = saved.find((r) => belongs(r) && hasIdentifier(r, item.match));
        if (resource) {
          found.set(item.key, { resource, by: 'source-id' });
        }
      }
    });
    if (cameFromHere) {
      const withId = ofType.filter((i) => fileIds.get(i.key) && !found.has(i.key));
      await inTurns(chunks(withId, 50), async (some) => {
        const _id = some.map((i) => fileIds.get(i.key)).join(',');
        const saved = await medplum.searchResources(type, { _id, _count: '500' }, fresh);
        for (const item of some) {
          const resource = saved.find((r) => r.id === fileIds.get(item.key) && belongs(r));
          if (resource) {
            found.set(item.key, { resource, by: 'id' });
          }
        }
      });
    }
  }
  return found;
}

/** An identifier search value, with FHIR's special characters escaped. */
function token(match: ImportItem['match']): string {
  return match ? `${match.system}|${match.value.replace(/[\\,$|]/g, '\\$&')}` : '';
}

function hasIdentifier(resource: Resource, match: ImportItem['match']): boolean {
  const { identifier } = resource as { identifier?: Identifier | Identifier[] };
  return [identifier ?? []]
    .flat()
    .some((i) => i.system === match?.system && i.value === match?.value);
}
