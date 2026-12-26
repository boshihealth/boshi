import { visitKind, type SavedVisit } from '@boshi/forms';
import type { MedplumClient } from '@medplum/core';
import type { DocumentReference, Encounter, Procedure, Resource } from '@medplum/fhirtypes';
import {
  allergyItem,
  bloodTypeItem,
  conditionItem,
  currentBloodType,
  immunizationItem,
  isMistake,
  medicationItem,
  procedureItem,
  visionItem,
  visitItem,
} from '../../member/records.ts';
import {
  changesOf,
  isWholeHistory,
  mergeSnapshots,
  snapshotsOf,
  summaryView,
  VERSION_LIMIT,
  type RecordChanges,
  type VersionView,
} from '../../member/versions.ts';

const NO_CACHE = { cache: 'no-cache' as const };

const readVersions = (medplum: MedplumClient, resource: Resource) =>
  medplum.readHistory(resource.resourceType, resource.id ?? '', { count: VERSION_LIMIT }, NO_CACHE);

/** What the Summary shows of one version of a record. */
function view(resource: Resource): VersionView {
  switch (resource.resourceType) {
    case 'MedicationRequest':
    case 'MedicationStatement':
      return summaryView(medicationItem(resource));
    case 'Condition':
      return summaryView(conditionItem(resource));
    case 'AllergyIntolerance':
      return summaryView(allergyItem(resource));
    case 'Procedure':
      return summaryView(procedureItem(resource));
    case 'Immunization':
      return summaryView(immunizationItem(resource));
    case 'VisionPrescription':
      return summaryView(visionItem(resource));
    case 'Observation': {
      const type = currentBloodType([resource]);
      return type ? summaryView(bloodTypeItem(type.label, resource)) : { facts: [] };
    }
    default:
      return { facts: [] };
  }
}

/** The visit that these versions of its records make up. */
function visitFrom(records: Resource[]): SavedVisit | undefined {
  const live = records.filter((r) => !isMistake(r));
  const encounter = live.find((r): r is Encounter => r.resourceType === 'Encounter');
  const note = live.find((r): r is DocumentReference => r.resourceType === 'DocumentReference');
  return encounter
    ? {
        encounter,
        procedures: live.filter((r): r is Procedure => r.resourceType === 'Procedure'),
        ...(note ? { note } : {}),
      }
    : undefined;
}

/**
 * What changed in a Summary entry over time. A visit the family logged is several records saved
 * together, so all of them are read, including dropped procedures and notes. A portal's visit
 * arrives in pieces, which would look like changes, so only the visit itself is compared.
 */
export async function loadEntryChanges(
  medplum: MedplumClient,
  resource: Resource,
): Promise<RecordChanges<unknown>> {
  if (resource.resourceType !== 'Encounter') {
    const history = await readVersions(medplum, resource);
    return changesOf(snapshotsOf<Resource>(history), view, isWholeHistory(history));
  }
  const byVisit = { encounter: `Encounter/${resource.id ?? ''}`, _count: '100' };
  const parts: Resource[][] = visitKind(resource)
    ? await Promise.all([
        medplum.searchResources('Procedure', byVisit, NO_CACHE),
        medplum.searchResources('DocumentReference', byVisit, NO_CACHE),
      ])
    : [];
  const histories = await Promise.all(
    [resource, ...parts.flat()].map((r) => readVersions(medplum, r)),
  );
  return changesOf(
    mergeSnapshots(histories.map((h) => snapshotsOf<Resource>(h))),
    (records) => {
      const visit = visitFrom(records);
      return visit ? summaryView(visitItem(visit)) : { facts: [] };
    },
    histories.every(isWholeHistory),
  );
}
