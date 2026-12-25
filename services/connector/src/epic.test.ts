import type { Resource } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { epic } from './epic.ts';
import { PortalReader } from './portal-reader.ts';

const FHIR = 'https://portal.test/api/FHIR/R4';

type Answer = () => Response;

/** A made-up portal: answers by "Type?query" or "Type/id"; everything else finds nothing. */
function portal(answers: Record<string, Answer | Answer[]>) {
  const asked: string[] = [];
  const waits: number[] = [];
  const tokens = new Set<string | null>();
  const reader = new PortalReader({
    fhirUrl: FHIR,
    accessToken: 'made-up-token',
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const path = decodeURIComponent(url.href.slice(FHIR.length + 1));
      asked.push(path);
      tokens.add(new Headers(init?.headers).get('authorization'));
      const answer = answers[path];
      const next = Array.isArray(answer)
        ? answer.length > 1
          ? answer.shift()
          : answer[0]
        : answer;
      return Promise.resolve(next?.() ?? bundle([])());
    },
  });
  return { reader, asked, waits, tokens };
}

const bundle =
  (resources: object[], next?: string): Answer =>
  () =>
    Response.json({
      resourceType: 'Bundle',
      type: 'searchset',
      entry: resources.map((resource) => ({ resource })),
      ...(next ? { link: [{ relation: 'next', url: next }] } : {}),
    });
const status =
  (code: number, headers: Record<string, string> = {}): Answer =>
  () =>
    new Response('{}', { status: code, headers });
const ids = (records: Resource[]) => records.map((r) => `${r.resourceType}/${r.id ?? ''}`).sort();
const patient = { reference: 'Patient/pat' };

describe('reading from Epic', () => {
  it('reads every page, and the doctors, clinics and medicines records point to', async () => {
    const { reader, asked, tokens } = portal({
      'Encounter?patient=pat': bundle(
        [
          {
            resourceType: 'Encounter',
            id: 'e1',
            subject: patient,
            participant: [{ individual: { reference: 'PractitionerRole/r1' } }],
          },
          // Epic mixes notes about the search into the results.
          { resourceType: 'OperationOutcome', id: 'o' },
        ],
        `${FHIR}/Encounter?page=2`,
      ),
      'Encounter?page=2': bundle([
        {
          resourceType: 'Encounter',
          id: 'e2',
          serviceProvider: { reference: `${FHIR}/Organization/org` },
          partOf: { reference: 'https://elsewhere.test/Organization/other' },
        },
      ]),
      'PractitionerRole/r1': () =>
        Response.json({
          resourceType: 'PractitionerRole',
          id: 'r1',
          practitioner: { reference: 'Practitioner/doc' },
        }),
      'Practitioner/doc': () => Response.json({ resourceType: 'Practitioner', id: 'doc' }),
      'Organization/org': status(403),
    });
    const { records, problems, signInEnded } = await epic.fetchRecords(reader, 'pat');
    expect(ids(records)).toEqual([
      'Encounter/e1',
      'Encounter/e2',
      'Practitioner/doc',
      'PractitionerRole/r1',
    ]);
    // A clinic that isn't allowed is no loss worth telling the family about.
    expect(problems).toEqual([]);
    expect(signInEnded).toBe(false);
    expect(asked).toContain('Observation?patient=pat&category=laboratory');
    expect(asked.filter((a) => a === 'Organization/org')).toHaveLength(1);
    expect([...tokens]).toEqual(['Bearer made-up-token']);
  });

  it('carries on without a kind of record that isn’t allowed, and says which', async () => {
    const { reader } = portal({
      'Coverage?patient=pat': status(403),
      'Goal?patient=pat': status(400),
      'Immunization?patient=pat': bundle([{ resourceType: 'Immunization', id: 'i1' }]),
    });
    const { records, problems } = await epic.fetchRecords(reader, 'pat');
    expect(ids(records)).toEqual(['Immunization/i1']);
    expect(problems).toEqual([
      { type: 'Coverage', reason: 'not-available' },
      { type: 'Goal', reason: 'not-available' },
    ]);
  });

  it('waits and tries again when the portal is busy, then gives up on that kind', async () => {
    const { reader, asked, waits } = portal({
      'Procedure?patient=pat': [
        status(429, { 'retry-after': '7' }),
        status(503),
        bundle([{ resourceType: 'Procedure', id: 'p1' }]),
      ],
      'Device?patient=pat': status(500),
    });
    const { records, problems } = await epic.fetchRecords(reader, 'pat');
    expect(ids(records)).toEqual(['Procedure/p1']);
    expect(problems).toEqual([{ type: 'Device', reason: 'failed' }]);
    expect(asked.filter((a) => a.startsWith('Device'))).toHaveLength(4);
    expect(waits).toContain(7000);
  });

  it('keeps what it read when the sign-in ends part-way', async () => {
    const { reader } = portal({
      'AllergyIntolerance?patient=pat': bundle(
        [{ resourceType: 'AllergyIntolerance', id: 'a1' }],
        `${FHIR}/AllergyIntolerance?page=2`,
      ),
      'AllergyIntolerance?page=2': status(401),
    });
    const { records, problems, signInEnded } = await epic.fetchRecords(reader, 'pat');
    expect(ids(records)).toContain('AllergyIntolerance/a1');
    expect(problems).toEqual([]);
    expect(signInEnded).toBe(true);
  });

  it('only reads: it asks for nothing that could change who sees what', () => {
    for (const type of ['Patient', 'AccessPolicy', 'ProjectMembership', 'Binary']) {
      expect(epic.creates).not.toContain(type);
    }
  });
});

describe('PortalReader', () => {
  it('never sends the sign-in outside the portal, whatever a page link says', async () => {
    for (const next of [
      'https://elsewhere.test/api/FHIR/R4/Goal',
      `${FHIR}/../../secret`,
      'http://portal.test/api/FHIR/R4/Goal',
    ]) {
      const { reader, asked } = portal({ 'Goal?patient=pat': bundle([], next) });
      await expect(reader.search('Goal', { patient: 'pat' }, () => undefined)).rejects.toThrow(
        'outside the portal',
      );
      expect(asked).toEqual(['Goal?patient=pat']);
    }
  });

  it('stops at a page it has already seen', async () => {
    const { reader } = portal({
      'Goal?patient=pat': bundle([], `${FHIR}/Goal?patient=pat`),
    });
    await expect(reader.search('Goal', { patient: 'pat' }, () => undefined)).rejects.toThrow(
      'too many pages',
    );
  });

  it('fetches files as they are or wrapped in a Binary record, and only the portal’s own', async () => {
    const pdf = { 'content-type': 'application/pdf' };
    const { reader, asked } = portal({
      'Binary/raw': () => new Response('%PDF raw', { headers: pdf }),
      'Binary/wrapped': () =>
        Response.json({
          resourceType: 'Binary',
          contentType: 'application/pdf',
          data: btoa('%PDF wrapped'),
        }),
    });
    const read = async (url: string) => {
      const file = await reader.file(url, 'application/pdf');
      return file && [new TextDecoder().decode(file.data), file.contentType];
    };
    expect(await read(`${FHIR}/Binary/raw`)).toEqual(['%PDF raw', 'application/pdf']);
    expect(await read(`${FHIR}/Binary/wrapped`)).toEqual(['%PDF wrapped', 'application/pdf']);
    asked.length = 0;
    expect(await read('https://elsewhere.test/Binary/raw')).toBeUndefined();
    expect(await read(`${FHIR}/Patient/pat`)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('stops when told to', async () => {
    const stop = new AbortController();
    stop.abort();
    const reader = new PortalReader({
      fhirUrl: FHIR,
      accessToken: 'x',
      signal: stop.signal,
      fetch: () => Promise.reject(new Error('should not be called')),
    });
    await expect(reader.read('Goal/g')).rejects.toThrow(/abort/i);
  });
});
