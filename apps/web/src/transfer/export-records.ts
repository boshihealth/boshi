import { parseSourceUri } from '@boshi/fhir-model';
import { newUuid } from '@boshi/forms';
import {
  attachmentsOf,
  buildExportBundle,
  chunks,
  forEachReference,
  inTurns,
  MEMBER_RECORD_TYPES,
  SHARED_RECORD_TYPES,
  type SharedRecordType,
} from '@boshi/phr';
import {
  getStatus,
  OperationOutcomeError,
  type MedplumClient,
  type QueryTypes,
} from '@medplum/core';
import type { Bundle, Patient, Resource, ResourceType } from '@medplum/fhirtypes';
import { memberDisplayName } from '../household.ts';
import { blobToBase64, downloadFile, ownFileUrl } from './files.ts';

const PAGE = '500';
const fresh = { cache: 'no-cache' as const };
const refOf = (r: Resource) => `${r.resourceType}/${r.id ?? ''}`;

export interface ExportResult {
  bundle: Bundle;
  /** How many records it holds, people not counted. */
  count: number;
  /** Record types this login isn't allowed to read, so the file can't hold them. */
  notAllowed: string[];
}

/** Reads everything the signed-in person can see about these members, with their files inside. */
export async function exportRecords(
  medplum: MedplumClient,
  members: Patient[],
  householdName?: string,
): Promise<ExportResult> {
  const records = new Map<string, Resource>();
  const notAllowed = new Set<string>();

  const add = async (type: ResourceType, query: QueryTypes) => {
    try {
      for await (const page of medplum.searchResourcePages(type, query, fresh)) {
        for (const resource of page) {
          records.set(refOf(resource), structuredClone(resource));
        }
      }
    } catch (err) {
      if (err instanceof OperationOutcomeError && getStatus(err.outcome) === 403) {
        notAllowed.add(type);
        return;
      }
      throw err;
    }
  };

  // Read the members again too: the list on screen can be older than the server's.
  const patients = await Promise.all(
    members.map((m) => medplum.readResource('Patient', m.id ?? '', fresh)),
  );
  for (const patient of patients) {
    await inTurns([...MEMBER_RECORD_TYPES], (type) =>
      add(type, { patient: refOf(patient), _count: PAGE }),
    );
  }

  // Providers, clinics and medicines the records point to, then what those point to.
  const asked = new Set<string>();
  const addShared = async () => {
    for (;;) {
      const wanted = new Map<SharedRecordType, string[]>();
      for (const record of records.values()) {
        forEachReference(record, ({ reference = '' }) => {
          const [type, id] = reference.split('/');
          const shared = SHARED_RECORD_TYPES.find((t) => t === type);
          if (shared && id && !records.has(reference) && !asked.has(reference)) {
            asked.add(reference);
            wanted.set(shared, [...(wanted.get(shared) ?? []), id]);
          }
        });
      }
      if (wanted.size === 0) {
        return;
      }
      for (const [type, ids] of wanted) {
        await inTurns(chunks(ids, 50), (some) => add(type, { _id: some.join(','), _count: PAGE }));
      }
    }
  };
  await addShared();
  const providers = [...records.values()]
    .filter((r) => r.resourceType === 'Practitioner')
    .map(refOf);
  await inTurns(chunks(providers, 50), (some) =>
    add('PractitionerRole', { practitioner: some.join(','), _count: PAGE }),
  );
  await addShared();
  await inTurns(chunks([...records.keys()], 50), (some) =>
    add('Provenance', { target: some.join(','), _count: PAGE }),
  );

  leaveOutLogins(records);
  await putFilesInside(medplum, [...records.values()]);

  const bundle = buildExportBundle({
    patients,
    records: [...records.values()],
    ...(householdName ? { householdName } : {}),
    now: new Date().toISOString(),
    fhirBaseUrl: medplum.fhirUrl().toString().replace(/\/?$/, '/'),
    newId: newUuid,
  });
  return { bundle, count: records.size, notAllowed: [...notAllowed] };
}

/**
 * A parent's login profile is also a Practitioner, but not a doctor: it stays out of the file,
 * and records that point to it (e.g. who filled in a form) keep the name.
 */
function leaveOutLogins(records: Map<string, Resource>): void {
  const names = new Map<string, string>();
  for (const [key, r] of records) {
    if (r.resourceType === 'Practitioner' && !parseSourceUri(r.meta?.source ?? '')) {
      names.set(key, memberDisplayName({ resourceType: 'Patient', name: r.name }));
      records.delete(key);
    }
  }
  for (const [key, r] of records) {
    if (r.resourceType === 'PractitionerRole' && names.has(r.practitioner?.reference ?? '')) {
      records.delete(key);
    }
  }
  for (const record of records.values()) {
    forEachReference(record, (ref) => {
      const name = names.get(ref.reference ?? '');
      if (name) {
        ref.display ??= name;
      }
    });
  }
}

/** Replaces each link to a stored file with the file itself, so the export stands on its own. */
async function putFilesInside(medplum: MedplumClient, records: Resource[]): Promise<void> {
  const linked = records
    .flatMap(attachmentsOf)
    .filter((a) => a.url && !a.data && ownFileUrl(medplum, a.url));
  await inTurns(linked, async (attachment) => {
    let blob: Blob | undefined;
    try {
      blob = await downloadFile(medplum, attachment.url ?? '');
    } catch {
      blob = undefined;
    }
    // A web page in place of the file means the link led somewhere else (see DocumentViewer).
    if (!blob || (blob.type.startsWith('text/html') && attachment.contentType !== 'text/html')) {
      throw new Error(
        `We couldn't read the file "${attachment.title ?? 'untitled'}", so nothing was exported. Try again.`,
      );
    }
    attachment.data = await blobToBase64(blob);
    delete attachment.url;
  });
}
