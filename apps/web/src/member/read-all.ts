import type { MedplumClient } from '@medplum/core';
import type { ExtractResource } from '@medplum/fhirtypes';

/**
 * Every record a search finds. Years of records can be more than the 1,000 Medplum gives at once,
 * and a list that stops there would silently miss the oldest, so this reads every page.
 */
export async function readAll<T extends 'DiagnosticReport' | 'DocumentReference' | 'Observation'>(
  medplum: MedplumClient,
  type: T,
  query: Record<string, string>,
): Promise<ExtractResource<T>[]> {
  const pages = medplum.searchResourcePages(
    type,
    { ...query, _count: '1000' },
    { cache: 'no-cache' },
  );
  // By id: something saved between two pages can move a record onto both.
  const found = new Map<string, ExtractResource<T>>();
  for await (const page of pages) {
    for (const resource of page) {
      // TypeScript can't look inside the type while T is open; search results always have an id.
      found.set((resource as { id: string }).id, resource);
    }
  }
  return [...found.values()];
}
