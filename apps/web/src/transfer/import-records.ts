import { newUuid } from '@boshi/forms';
import {
  attachmentsOf,
  findExisting,
  inTurns,
  planImport,
  saveRecords,
  startState,
  staysInline,
  type ParsedFile,
  type SaveResult,
} from '@boshi/phr';
import { createReference, OperationOutcomeError, type MedplumClient } from '@medplum/core';
import type { Patient } from '@medplum/fhirtypes';
import { base64ToBlob } from './files.ts';

/** The id Medplum gives the answer to a request that is too big. */
const TOO_LARGE = 'content-too-large';

export interface ImportCounts extends SaveResult {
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
 * Brings a file's records in for one member, as the signed-in person. Leaves out single
 * records the server refuses; if the import stops, importing the file again carries on without
 * adding copies.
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

  /** Files stored in this run: a batch that is sent again doesn't store them twice. */
  const stored = new Map<string, string>();
  const saved = await saveRecords(plan.items, {
    state,
    author: createReference(profile),
    fileName,
    newId: newUuid,
    onProgress,
    prepare: async (batch) => {
      const files = batch
        .filter((r) => r.action !== 'unchanged')
        .flatMap((r) =>
          attachmentsOf(r.resource).map((attachment, i) => ({
            attachment,
            key: `${r.item.key} ${String(i)}`,
          })),
        )
        .filter(({ attachment: a }) => a.data && !staysInline(a));
      await inTurns(files, async ({ attachment, key }) => {
        const contentType = attachment.contentType ?? 'application/octet-stream';
        const url =
          stored.get(key) ??
          (
            await medplum.createAttachment({
              data: base64ToBlob(attachment.data ?? '', contentType),
              contentType,
              securityContext: createReference(member),
              ...(attachment.title ? { filename: attachment.title } : {}),
            })
          ).url;
        if (!url) {
          throw new Error("A file couldn't be stored.");
        }
        stored.set(key, url);
        attachment.url = url;
        delete attachment.data;
      });
    },
    send: async (transaction) => {
      try {
        return await medplum.executeBatch(transaction);
      } catch (err) {
        // Anything else can be an outage: the client reports those as bad requests too.
        if (err instanceof OperationOutcomeError && err.outcome.id === TOO_LARGE) {
          return undefined;
        }
        throw err;
      }
    },
  });
  medplum.invalidateAll();
  return { ...saved, skipped: plan.skipped.length };
}
