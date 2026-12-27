import type { Bundle, DocumentReference } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { expect, it, vi } from 'vitest';
import { readAll } from './read-all.ts';

it('reads every page, and a record on two pages once', async () => {
  const page = (ids: string[], next?: string): Bundle<DocumentReference> => ({
    resourceType: 'Bundle',
    type: 'searchset',
    entry: ids.map((id) => ({
      resource: { resourceType: 'DocumentReference', id, status: 'current', content: [] },
    })),
    ...(next ? { link: [{ relation: 'next', url: next }] } : {}),
  });
  const medplum = new MockClient();
  // MockClient itself only ever gives one page.
  vi.spyOn(medplum, 'search').mockImplementation(((_type: string, query: URLSearchParams) =>
    Promise.resolve(
      query.get('_offset')
        ? page(['b', 'c'])
        : page(['a', 'b'], 'https://example.test/fhir/R4/DocumentReference?_offset=2'),
    )) as unknown as typeof medplum.search);

  const found = await readAll(medplum, 'DocumentReference', { patient: 'Patient/x' });
  expect(found.map((d) => d.id)).toEqual(['a', 'b', 'c']);
});
