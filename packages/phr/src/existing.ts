import type { Identifier, Resource, ResourceType } from '@medplum/fhirtypes';
import type { ImportItem } from './import.ts';
import { forEachReference } from './references.ts';
import { isSharedRecordType } from './types.ts';
import type { ExistingMatch } from './write.ts';

export interface FindOptions {
  /** "Patient/<id>" of the member the records are for. */
  memberRef: string;
  /** Searches the household's records of one type. */
  search: (type: ResourceType, params: Record<string, string>) => Promise<Resource[]>;
  /** Records' ids by key, when the file was exported from this same member: they match by id too. */
  ids?: Map<string, string | undefined>;
}

/**
 * The household's own copies of the incoming records: by source ID from an earlier import, or by
 * id when the file was exported from this member. A match on another member's record is ignored,
 * so records brought in for the wrong person can never change someone else's.
 */
export async function findExisting(
  items: ImportItem[],
  { memberRef, search, ids }: FindOptions,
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
  for (const [type, ofType] of byType) {
    const withMatch = ofType.filter((i) => i.match);
    await inTurns(chunks(withMatch, 20), async (some) => {
      const identifier = some.map((i) => token(i.match)).join(',');
      const saved = await search(type, { identifier, _count: '500' });
      for (const item of some) {
        const resource = saved.find((r) => belongs(r) && hasIdentifier(r, item.match));
        if (resource) {
          found.set(item.key, { resource, by: 'source-id' });
        }
      }
    });
    if (ids) {
      const withId = ofType.filter((i) => ids.get(i.key) && !found.has(i.key));
      await inTurns(chunks(withId, 50), async (some) => {
        const _id = some.map((i) => ids.get(i.key)).join(',');
        const saved = await search(type, { _id, _count: '500' });
        for (const item of some) {
          const resource = saved.find((r) => r.id === ids.get(item.key) && belongs(r));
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

export function chunks<T>(list: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );
}

/** Runs `work` for each item, a few at a time, so a small home server isn't flooded. */
export async function inTurns<T>(list: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        await work(item);
      }
    }),
  );
}
