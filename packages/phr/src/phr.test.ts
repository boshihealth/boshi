import { HIDDEN_TAG, isSourceIdSystem, parseSourceUri, sourceUri } from '@boshi/fhir-model';
import type {
  Bundle,
  DocumentReference,
  Encounter,
  MedicationRequest,
  Observation,
  Patient,
  Practitioner,
  Provenance,
  Resource,
} from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  batchTransaction,
  buildExportBundle,
  packGroups,
  parseRecordsFile,
  planImport,
  recordResults,
  resolveBatch,
  startState,
  toNdjson,
  writeOrder,
  type ExistingMatch,
  type ImportPlan,
} from './index.ts';

const NOW = '2026-12-24T10:00:00.000Z';
const MANUAL = sourceUri('manual');
const member = { reference: 'Patient/kid' };
const author = { reference: 'Practitioner/parent' };

function ids() {
  let n = 0;
  return () => `id-${String(++n)}`;
}

const jane: Patient = {
  resourceType: 'Patient',
  id: 'jane',
  name: [{ given: ['Jane'], family: 'Doe' }],
  birthDate: '2018-04-30',
};
const sam: Patient = { resourceType: 'Patient', id: 'sam', name: [{ text: 'Sam Doe' }] };
const doctor: Practitioner = {
  resourceType: 'Practitioner',
  id: 'lin',
  name: [{ text: 'Dr. Lin' }],
};
const visit: Encounter = {
  resourceType: 'Encounter',
  id: 'visit',
  meta: { source: MANUAL, lastUpdated: '2026-12-01T00:00:00Z', versionId: '3' },
  status: 'finished',
  class: { code: 'AMB' },
  subject: { reference: 'Patient/jane' },
  participant: [{ individual: { reference: 'Practitioner/lin', display: 'Dr. Lin' } }],
};
const weight = (over: Partial<Observation> = {}): Observation => ({
  resourceType: 'Observation',
  id: 'weight',
  status: 'final',
  code: { text: 'Weight' },
  subject: { reference: 'Patient/jane' },
  encounter: { reference: 'Encounter/visit' },
  ...over,
});

const file = (...resources: Resource[]) =>
  parseRecordsFile(
    JSON.stringify({
      resourceType: 'Bundle',
      type: 'collection',
      entry: resources.map((resource) => ({ resource })),
    } satisfies Bundle),
  );
const plan = (...resources: Resource[]) =>
  planImport({ file: file(...resources), member, fileName: 'jane.json' });
const typesOf = (p: ImportPlan) => p.items.map((i) => i.resourceType).sort();

describe('reading a file', () => {
  it('reads a Bundle, one resource, an array and NDJSON', () => {
    expect(file(jane, visit).entries).toHaveLength(2);
    expect(parseRecordsFile(JSON.stringify(visit)).entries).toHaveLength(1);
    expect(parseRecordsFile(JSON.stringify([jane, visit])).entries).toHaveLength(2);
    const lines = parseRecordsFile(
      `${String.fromCharCode(0xfeff)}${JSON.stringify(jane)}\nnot json\n${JSON.stringify(visit)}\n`,
    );
    expect(lines.entries).toHaveLength(2);
    expect(lines.unreadLines).toEqual([2]);
    expect(lines.patients).toMatchObject([
      { key: 'Patient/jane', name: 'Jane Doe', birthDate: '2018-04-30' },
    ]);
  });

  it('says so in plain words when it is not a health records file', () => {
    expect(() => parseRecordsFile('%PDF-1.7')).toThrow(/doesn't look like a FHIR file/);
    expect(() => parseRecordsFile('{"hello":1}')).toThrow(/no health records/);
  });
});

describe('planning an import', () => {
  it('never writes anything that changes access, only health records', () => {
    const p = plan(
      jane,
      visit,
      { resourceType: 'AccessPolicy', id: 'a' },
      { resourceType: 'Bot', id: 'b' },
      { resourceType: 'ProjectMembership', id: 'c' } as Resource,
    );
    expect(typesOf(p)).toEqual(['Encounter']);
    expect(p.skipped.map((s) => s.type)).toEqual(['AccessPolicy', 'Bot', 'ProjectMembership']);
  });

  it('points records at the member, and drops links to records not coming in', () => {
    const p = plan(jane, { ...visit, serviceProvider: { reference: 'Organization/elsewhere' } });
    const encounter = p.items[0]?.resource as Encounter;
    expect(encounter.id).toBeUndefined();
    expect(encounter.subject?.reference).toBe('Patient/kid');
    expect(encounter.participant?.[0]?.individual).toEqual({ display: 'Dr. Lin' });
    expect(encounter.serviceProvider).toEqual({ display: 'Not in the imported file' });
  });

  it('brings in providers only when a record points to them', () => {
    const p = plan(jane, visit, doctor, { ...doctor, id: 'stranger' });
    expect(typesOf(p)).toEqual(['Encounter', 'Practitioner']);
    expect(p.skipped).toEqual([{ type: 'Practitioner', reason: 'not-linked' }]);
  });

  it('asks whose records they are, and leaves out everyone else', () => {
    const several = file(jane, sam, visit, {
      ...visit,
      id: 'v2',
      subject: { reference: 'Patient/sam' },
    });
    expect(() => planImport({ file: several, member, fileName: 'f' })).toThrow(/several people/);
    const p = planImport({ file: several, member, fileName: 'f', sourcePatient: 'Patient/sam' });
    expect(p.items.map((i) => i.key)).toEqual(['Encounter/v2']);
    expect(p.skipped).toEqual([{ type: 'Encounter', reason: 'someone-else' }]);
  });

  it('keeps a Boshi source, and marks anything else as from this file', () => {
    const p = plan(jane, visit, weight());
    expect(p.items.map((i) => parseSourceUri(i.resource.meta?.source ?? ''))).toEqual([
      { plugin: 'manual' },
      { plugin: 'file-import', origin: 'jane.json' },
    ]);
  });

  it('keeps the same id across files from one origin, and different ones across people', () => {
    const match = (p: Patient) =>
      plan(p, weight({ subject: { reference: `Patient/${p.id ?? ''}` } })).items[0]?.match;
    expect(match(jane)).toEqual(match(jane));
    expect(isSourceIdSystem(match(jane)?.system)).toBe(true);
    expect(match(jane)?.system).not.toBe(match(sam)?.system);
  });

  it('puts files kept as Binary records inside their document', () => {
    const doc: DocumentReference = {
      resourceType: 'DocumentReference',
      id: 'd',
      status: 'current',
      subject: { reference: 'Patient/jane' },
      content: [
        { attachment: { url: 'Binary/scan' } },
        { attachment: { url: 'Binary/missing', title: 'Gone' } },
      ],
    };
    const p = plan(jane, doc, {
      resourceType: 'Binary',
      id: 'scan',
      contentType: 'image/png',
      data: 'aGk=',
    });
    expect((p.items[0]?.resource as DocumentReference).content.map((c) => c.attachment)).toEqual([
      { data: 'aGk=', contentType: 'image/png' },
      { title: 'Gone' },
    ]);
  });
});

/** Runs an import against a pretend server that only hands out ids. */
function run(p: ImportPlan, existing = new Map<string, ExistingMatch>(), size = 100) {
  const state = startState(existing);
  const newId = ids();
  const written: Resource[] = [];
  const actions: Record<string, string> = {};
  for (const batch of packGroups(writeOrder(p.items), size)) {
    const resolved = resolveBatch(batch.flat(), state, newId);
    for (const r of resolved) {
      actions[r.item.key] = r.action;
    }
    const bundle = batchTransaction(resolved, { author, now: NOW, fileName: 'jane.json' });
    if (bundle) {
      const reply: Bundle = {
        resourceType: 'Bundle',
        type: 'transaction-response',
        entry: bundle.entry?.map((e, i) => ({
          response: {
            status: '201',
            location: `${e.resource?.resourceType ?? ''}/${String(written.length)}-${String(i)}/_history/1`,
          },
        })),
      };
      recordResults(resolved, reply, state);
      written.push(...(bundle.entry ?? []).flatMap((e) => (e.resource ? [e.resource] : [])));
    }
  }
  return { state, written, actions };
}

const saved = (p: ImportPlan, key: string, change: Partial<Resource> = {}) => {
  const item = p.items.find((i) => i.key === key);
  const resource = { ...structuredClone(item?.resource), id: 'here', ...change } as Resource;
  return new Map<string, ExistingMatch>([[key, { resource, by: 'source-id' }]]);
};

describe('writing an import', () => {
  it('writes records after those they point to, across batches', () => {
    const p = plan(jane, weight(), visit, doctor);
    const { written } = run(p, new Map(), 1);
    const records = written.filter((r) => r.resourceType !== 'Provenance');
    expect(records.map((r) => r.resourceType)).toEqual([
      'Practitioner',
      'Encounter',
      'Observation',
    ]);
    expect((records[2] as Observation).encounter?.reference).toMatch(/^Encounter\//);
    expect(JSON.stringify(written)).not.toContain('urn:boshi-import:');
  });

  it('keeps records that point to each other in one transaction', () => {
    const loop = { ...visit, partOf: { reference: 'Encounter/v2' } };
    const other = { ...visit, id: 'v2', partOf: { reference: 'Encounter/visit' } };
    const groups = packGroups(writeOrder(plan(jane, loop, other).items), 1);
    expect(groups.map((g) => g.flat().length)).toEqual([2]);
  });

  it('notes who imported the records, and from which file', () => {
    const { written } = run(plan(jane, visit));
    expect(written.at(-1)).toMatchObject({
      resourceType: 'Provenance',
      agent: [{ who: author }],
      entity: [{ what: { display: 'jane.json' } }],
    });
  });

  it('keeps edits made here unless the file has something newer', () => {
    const first = plan(jane, visit);
    const edited = saved(first, 'Encounter/visit', { status: 'cancelled' });
    expect(run(first, edited).actions).toEqual({ 'Encounter/visit': 'unchanged' });
    expect(run(first, edited).written).toEqual([]);

    const newer = plan(jane, {
      ...visit,
      meta: { source: MANUAL, lastUpdated: '2026-12-20T00:00:00Z' },
    });
    expect(run(newer, edited).actions).toEqual({ 'Encounter/visit': 'update' });
  });

  it('updates a changed portal record in place, still hidden', () => {
    const first = plan(jane, weight({ encounter: undefined }));
    const [match] = saved(first, 'Observation/weight').values();
    const hidden = { ...match?.resource.meta, tag: [HIDDEN_TAG] };
    const existing = saved(first, 'Observation/weight', { meta: hidden });
    expect(run(first, existing).actions).toEqual({ 'Observation/weight': 'unchanged' });

    const next = plan(jane, weight({ encounter: undefined, status: 'amended' }));
    const { written, actions } = run(next, existing);
    expect(actions).toEqual({ 'Observation/weight': 'update' });
    expect(written[0]).toMatchObject({
      id: 'here',
      status: 'amended',
      meta: { tag: [HIDDEN_TAG] },
    });
  });

  it('sees no change when only the time adherence was noted differs', () => {
    const pills = (dateAsserted: string, code = 'unknown'): MedicationRequest => ({
      resourceType: 'MedicationRequest',
      id: 'pills',
      extension: [
        {
          url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-medication-adherence',
          extension: [
            { url: 'medicationAdherence', valueCodeableConcept: { coding: [{ code }] } },
            { url: 'dateAsserted', valueDateTime: dateAsserted },
          ],
        },
      ],
      status: 'active',
      intent: 'order',
      medicationCodeableConcept: { text: 'Made-up pills' },
      subject: { reference: 'Patient/jane' },
    });
    const existing = saved(plan(jane, pills('2026-12-26T05:00:00Z')), 'MedicationRequest/pills');
    const action = (next: MedicationRequest) =>
      run(plan(jane, next), existing).actions['MedicationRequest/pills'];
    expect(action(pills('2026-12-27T05:00:00Z'))).toBe('unchanged');
    expect(action(pills('2026-12-27T05:00:00Z', 'not-taking'))).toBe('update');
  });

  it('never brings back a record the family removed', () => {
    const newer = plan(jane, { ...visit, meta: { lastUpdated: '2027-01-01T00:00:00Z' } });
    const removed = saved(newer, 'Encounter/visit', {
      status: 'entered-in-error',
    });
    expect(run(newer, removed).actions).toEqual({ 'Encounter/visit': 'unchanged' });
  });

  it('brings in where a record came from only along with the record', () => {
    const origin: Provenance = {
      resourceType: 'Provenance',
      id: 'p',
      target: [{ reference: 'Encounter/visit' }],
      recorded: NOW,
      agent: [{ who: { display: 'Jane' } }],
    };
    const p = plan(jane, visit, origin);
    expect(run(p).actions).toEqual({ 'Encounter/visit': 'create', 'Provenance/p': 'create' });
    expect(run(p, saved(p, 'Encounter/visit')).actions['Provenance/p']).toBe('unchanged');
  });

  it('stops if the server did not save a record', () => {
    const p = plan(jane, visit);
    const resolved = resolveBatch(p.items, startState(new Map()), ids());
    const reply: Bundle = {
      resourceType: 'Bundle',
      type: 'batch-response',
      entry: [{ response: { status: '400' } }],
    };
    expect(() => {
      recordResults(resolved, reply, startState(new Map()));
    }).toThrow(/didn't save a Encounter/);
  });
});

describe('exporting', () => {
  const bundle = buildExportBundle({
    patients: [jane],
    records: [
      { ...visit, meta: { ...visit.meta, project: 'secret-project', author } },
      weight(),
      doctor,
    ],
    now: NOW,
    fhirBaseUrl: 'https://boshi.example/fhir/R4/',
    newId: ids(),
  });

  it('starts with a cover page and the person, without server-only details', () => {
    expect(bundle.type).toBe('collection');
    expect(bundle.entry?.[0]?.resource).toMatchObject({
      resourceType: 'Composition',
      title: 'Health record of Jane Doe',
      subject: { reference: 'Patient/jane' },
    });
    expect(bundle.entry?.[1]?.fullUrl).toBe('https://boshi.example/fhir/R4/Patient/jane');
    expect(JSON.stringify(bundle)).not.toContain('secret-project');
  });

  it('comes back in without loss, as a Bundle or a .phr file', () => {
    for (const text of [JSON.stringify(bundle), toNdjson(bundle)]) {
      const parsed = parseRecordsFile(text);
      const { written } = run(planImport({ file: parsed, member, fileName: 'jane.phr' }));
      const back = written.find((r) => r.resourceType === 'Encounter');
      if (back?.resourceType !== 'Encounter') {
        throw new Error('The visit is missing');
      }
      const { subject, participant, identifier, meta, ...rest } = back;
      expect(rest).toEqual({
        resourceType: 'Encounter',
        status: visit.status,
        class: visit.class,
      });
      expect(meta?.source).toBe(MANUAL);
      expect(subject).toEqual(member);
      expect(participant?.[0]?.individual?.display).toBe('Dr. Lin');
      expect(identifier?.[0]?.value).toBe('visit');
      expect(written.filter((r) => r.resourceType !== 'Provenance')).toHaveLength(3);
    }
  });
});

describe('records straight from a portal', () => {
  const portal = { plugin: 'epic', origin: 'https://portal.test/api/FHIR/R4' };
  const fromPortal = (...resources: Resource[]) =>
    planImport({ file: file(jane, ...resources), member, fileName: 'Test portal', portal });

  it('marks them as the portal’s, whatever they say about themselves', () => {
    const [item] = fromPortal(
      weight({
        encounter: undefined,
        meta: { source: MANUAL, tag: [HIDDEN_TAG] },
        identifier: [
          { system: 'https://boshihealth.com/fhir/id/epic/other/Observation', value: 'x' },
          { system: 'urn:portal', value: 'kept' },
        ],
      }),
    ).items;
    const saved = item?.resource as Observation;
    expect(parseSourceUri(saved.meta?.source ?? '')).toEqual(portal);
    expect(saved.meta?.tag).toBeUndefined();
    expect(saved.identifier?.map((i) => i.value)).toEqual(['kept', 'weight']);
    expect(item?.match?.system).toMatch(/\/id\/epic\/[0-9a-f]{16}\/Observation$/);
    // The same record is recognised whoever's connection it comes through.
    expect(item?.match).toEqual(fromPortal(weight()).items[0]?.match);
  });

  it('leaves out records that aren’t clearly about the member', () => {
    const p = fromPortal(
      weight({ id: 'mine' }),
      weight({ id: 'nobody', subject: undefined }),
      weight({ id: 'not-sent', subject: { reference: 'Patient/stranger' } }),
      weight({
        id: 'mixed',
        subject: { reference: 'Patient/stranger' },
        performer: [{ reference: 'Patient/jane' }],
      }),
    );
    expect(p.items.map((i) => i.key)).toEqual(['Observation/mine']);
    expect(p.skipped).toHaveLength(3);
  });

  it('finds ids longer than 64 characters, which some Epic servers use', () => {
    const id = 'e'.repeat(90);
    const p = fromPortal(
      { ...visit, id },
      weight({ encounter: { reference: `${portal.origin}/Encounter/${id}` } }),
    );
    expect(p.items.find((i) => i.resourceType === 'Observation')?.refs).toEqual([
      `Encounter/${id}`,
    ]);
  });

  it('notes the connector, not a parent, as who brought them in', () => {
    const p = fromPortal(weight());
    const resolved = resolveBatch(p.items, startState(new Map()), ids());
    const bundle = batchTransaction(resolved, {
      author: { display: 'Boshi connector' },
      now: NOW,
      fileName: 'Test portal',
      portal,
    });
    const note = bundle?.entry?.at(-1)?.resource as Provenance;
    expect(parseSourceUri(note.meta?.source ?? '')).toEqual(portal);
    expect(note.agent[0]?.type?.coding?.[0]?.code).toBe('assembler');
  });
});
