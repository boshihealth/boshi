import {
  hideTransaction,
  visitKind,
  removalTransaction,
  separateTransaction,
  unhideTransaction,
  type Author,
  type ExistingRecords,
} from '@boshi/forms';
import { createReference, type MedplumClient } from '@medplum/core';
import type { QuestionnaireResponse, Resource } from '@medplum/fhirtypes';

const NO_CACHE = { cache: 'no-cache' as const };

/** The signed-in parent, as the author of what they save. */
export function currentAuthor(medplum: MedplumClient): Author | undefined {
  const profile = medplum.getProfile();
  return profile ? createReference(profile) : undefined;
}

/**
 * The id of the form response a record was made from: the newest Provenance about the record
 * names it as its source. Undefined for records made another way (e.g. from a portal).
 */
export async function findResponseId(
  medplum: MedplumClient,
  record: Resource,
): Promise<string | undefined> {
  const provenances = await medplum.searchResources(
    'Provenance',
    { target: `${record.resourceType}/${record.id ?? ''}`, _sort: '-recorded' },
    NO_CACHE,
  );
  for (const provenance of provenances) {
    const source = provenance.entity?.find((e) =>
      e.what.reference?.startsWith('QuestionnaireResponse/'),
    );
    if (source?.what.reference) {
      return source.what.reference.split('/')[1];
    }
  }
  return undefined;
}

/**
 * Everything one entry is made of, as saved now: the record, plus the eye exam (Encounter) a
 * vision prescription belongs to, or the procedures and notes of a logged visit. Read fresh, so an
 * edit starts from the current version.
 */
export async function entryRecords(medplum: MedplumClient, record: Resource): Promise<Resource[]> {
  const fresh = await medplum.readResource(record.resourceType, record.id ?? '', NO_CACHE);
  if (fresh.resourceType === 'Encounter' && visitKind(fresh)) {
    const byVisit = { encounter: `Encounter/${fresh.id}`, _count: '100' };
    const [procedures, notes] = await Promise.all([
      medplum.searchResources('Procedure', byVisit, NO_CACHE),
      medplum.searchResources('DocumentReference', byVisit, NO_CACHE),
    ]);
    const live = (r: { status?: string }) => r.status !== 'entered-in-error';
    return [fresh, ...procedures.filter(live), ...notes.filter(live)];
  }
  if (fresh.resourceType === 'VisionPrescription' && fresh.encounter?.reference) {
    const encounter = await medplum.readReference(fresh.encounter, NO_CACHE).catch(() => undefined);
    return encounter ? [encounter, fresh] : [fresh];
  }
  return [fresh];
}

/**
 * What an edit form needs to update an entry in place. The record keeps the version the form was
 * filled in from, so the save fails rather than overwrite a change made meanwhile.
 */
export async function loadExisting(
  medplum: MedplumClient,
  record: Resource,
): Promise<ExistingRecords> {
  const [records, responseId] = await Promise.all([
    entryRecords(medplum, record),
    findResponseId(medplum, record),
  ]);
  return {
    records: records.map((r) =>
      r.resourceType === record.resourceType && r.id === record.id ? record : r,
    ),
    ...(responseId ? { responseId } : {}),
  };
}

/**
 * Removes an entry the family made: marks the record (and its eye exam, and the form response it
 * came from) as entered in error, so it leaves the summary but its history stays.
 */
export async function removeEntry(medplum: MedplumClient, record: Resource): Promise<void> {
  const existing = await loadExisting(medplum, record);
  const response = existing.responseId
    ? await medplum
        .readResource('QuestionnaireResponse', existing.responseId, NO_CACHE)
        .catch((): QuestionnaireResponse | undefined => undefined)
    : undefined;
  const author = currentAuthor(medplum);
  if (!author) {
    throw new Error('Not signed in.');
  }
  await medplum.executeBatch(
    removalTransaction([...existing.records, ...(response ? [response] : [])], { author }),
  );
}

const readFresh = (medplum: MedplumClient, records: Resource[]) =>
  Promise.all(records.map((r) => medplum.readResource(r.resourceType, r.id ?? '', NO_CACHE)));

/** Hides an entry, every copy of it, from the summary, leaving what each says as it is. */
export async function hideEntry(medplum: MedplumClient, records: Resource[]): Promise<void> {
  await medplum.executeBatch(hideTransaction(...(await readFresh(medplum, records))));
}

/** Shows a hidden entry in the summary again. */
export async function unhideEntry(medplum: MedplumClient, records: Resource[]): Promise<void> {
  await medplum.executeBatch(unhideTransaction(...(await readFresh(medplum, records))));
}

/** Lists a record on its own, or lets it be matched with other sources' copies again. */
export async function setSeparate(
  medplum: MedplumClient,
  record: Resource,
  separate: boolean,
): Promise<void> {
  const fresh = await medplum.readResource(record.resourceType, record.id ?? '', NO_CACHE);
  await medplum.executeBatch(separateTransaction(fresh, separate));
}
