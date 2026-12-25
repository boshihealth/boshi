import { newUuid } from '@boshi/forms';
import {
  attachmentsOf,
  batchTransaction,
  findExisting,
  inTurns,
  packGroups,
  planImport,
  recordResults,
  resolveBatch,
  startState,
  staysInline,
  writeOrder,
  type ParsedFile,
} from '@boshi/phr';
import { createReference, type MedplumClient } from '@medplum/core';
import type { Patient } from '@medplum/fhirtypes';
import { base64ToBlob } from './files.ts';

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
  const state = startState(
    await findExisting(plan.items, {
      memberRef,
      search: (type, params) => medplum.searchResources(type, params, { cache: 'no-cache' }),
      ...(cameFromHere ? { ids: new Map(file.entries.map((e) => [e.key, e.resource.id])) } : {}),
    }),
  );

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
