import { HIDDEN_TAG, parseSourceUri } from '@boshi/fhir-model';
import type {
  Bundle,
  Condition,
  DocumentReference,
  Encounter,
  Identifier,
  Observation,
  Provenance,
  Resource,
} from '@medplum/fhirtypes';
import { beforeEach, describe, expect, it } from 'vitest';
import { epic } from './epic.ts';
import { HouseholdSession, Medplum } from './medplum.ts';
import { PortalReader } from './portal-reader.ts';
import { syncRecords, type SyncProgress } from './sync.ts';

const FHIR = 'https://portal.test/R4';
const MEDPLUM = 'http://medplum.test/';
const subject = { reference: 'Patient/pat' };

/** A made-up portal and a household to save into, as one `fetch`. */
class World {
  portal: Record<string, Resource[]> = {};
  files: Record<string, string | number> = {};
  saved: Resource[] = [];
  uploads: { body: string; type: string | null; for: string | null }[] = [];
  /** Record ids the server refuses, as Medplum does invalid FHIR: only that record is left out. */
  refuse = new Set<string>();
  /** Record ids that make the server refuse the whole transaction. */
  refuseAll = new Set<string>();
  /** Statuses to answer the next saves with. */
  trouble: number[] = [];
  transactions = 0;
  signIns = 0;

  readonly fetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return Promise.resolve(
      url.href.startsWith(FHIR) ? this.fromPortal(url) : this.medplum(url, init ?? {}),
    );
  };

  private fromPortal(url: URL): Response {
    const [type = '', id] = url.pathname.slice('/R4/'.length).split('/');
    if (type === 'Binary') {
      const file = this.files[id ?? ''] ?? 404;
      return typeof file === 'number' ? new Response('', { status: file }) : new Response(file);
    }
    const all = this.portal[type] ?? [];
    if (id) {
      const found = all.find((r) => r.id === id);
      return found ? Response.json(found) : new Response('', { status: 404 });
    }
    // One category is enough to find everything: the rest would only repeat it.
    const category = url.searchParams.get('category');
    const show = !category || ['laboratory', 'problem-list-item'].includes(category);
    return Response.json({
      resourceType: 'Bundle',
      entry: show ? all.map((resource) => ({ resource })) : [],
    });
  }

  private medplum(url: URL, init: RequestInit): Response {
    const type = url.pathname.slice('/fhir/R4/'.length);
    if (type === 'Binary') {
      const headers = new Headers(init.headers);
      this.uploads.push({
        body: new TextDecoder().decode(init.body as Uint8Array),
        type: headers.get('content-type'),
        for: headers.get('x-security-context'),
      });
      return Response.json({ resourceType: 'Binary', id: `file${String(this.uploads.length)}` });
    }
    if (init.method === 'GET') {
      const wanted = (url.searchParams.get('identifier') ?? '').split(',');
      const has = (r: Resource) =>
        ((r as { identifier?: Identifier[] }).identifier ?? []).some((i) =>
          wanted.includes(`${i.system ?? ''}|${i.value ?? ''}`),
        );
      const found = this.saved.filter((r) => r.resourceType === type && has(r));
      return Response.json({ entry: found.map((resource) => ({ resource })) });
    }
    this.transactions += 1;
    const status = this.trouble.shift();
    if (status) {
      return new Response('{}', { status });
    }
    const bundle = JSON.parse(init.body as string) as Bundle;
    const text = JSON.stringify(bundle);
    const holds = (ids: Set<string>, json: string) =>
      [...ids].some((id) => json.includes(`"value":"${id}"`));
    if (holds(this.refuseAll, text)) {
      return new Response('{}', { status: 400 });
    }
    const ids = new Map<string, string>();
    for (const [i, e] of (bundle.entry ?? []).entries()) {
      if (e.fullUrl) {
        ids.set(e.fullUrl, `${e.resource?.resourceType ?? ''}/s${String(this.saved.length + i)}`);
      }
    }
    const response = (bundle.entry ?? []).map((e, i) => {
      const { request } = e;
      const place = request?.url.includes('/')
        ? request.url
        : (ids.get(e.fullUrl ?? '') ?? `${request?.url ?? ''}/s${String(this.saved.length + i)}`);
      let json = JSON.stringify(e.resource);
      for (const [from, to] of ids) {
        json = json.replaceAll(from, to);
      }
      const resource = { ...(JSON.parse(json) as Resource), id: place.split('/')[1] ?? '' };
      return { place, resource, ok: !holds(this.refuse, json) };
    });
    for (const { place, resource } of response.filter((r) => r.ok)) {
      this.saved = this.saved.filter((r) => `${r.resourceType}/${r.id ?? ''}` !== place);
      this.saved.push(resource);
    }
    return Response.json({
      resourceType: 'Bundle',
      entry: response.map(({ place, ok }) => ({
        response: ok ? { status: '201', location: place } : { status: '400' },
      })),
    });
  }

  one<T extends Resource>(type: T['resourceType'], sourceId?: string): T {
    const found = this.saved.filter(
      (r) =>
        r.resourceType === type &&
        (!sourceId || JSON.stringify(r).includes(`"value":"${sourceId}"`)),
    );
    expect(found).toHaveLength(1);
    return found[0] as T;
  }
}

let world: World;
let progress: SyncProgress[];

const run = (signal?: AbortSignal) => {
  const wait = () => Promise.resolve();
  return syncRecords({
    plugin: epic,
    portal: new PortalReader({ fhirUrl: FHIR, accessToken: 'x', fetch: world.fetch, wait }),
    session: new HouseholdSession(
      new Medplum(MEDPLUM, world.fetch),
      () => {
        world.signIns += 1;
        return Promise.resolve('limited');
      },
      wait,
    ),
    fhirUrl: FHIR,
    portalName: 'Test portal',
    portalPatientId: 'pat',
    memberId: 'jane',
    onProgress: (p) => progress.push(p),
    ...(signal ? { signal } : {}),
  });
};

const lab = (id: string, over: Partial<Observation> = {}): Observation => ({
  resourceType: 'Observation',
  id,
  status: 'final',
  code: { text: 'Lead' },
  subject,
  ...over,
});
const visit: Encounter = {
  resourceType: 'Encounter',
  id: 'visit',
  status: 'finished',
  class: { code: 'AMB' },
  subject,
  participant: [{ individual: { reference: 'Practitioner/doc', display: 'Dr. Example' } }],
};
const note: DocumentReference = {
  resourceType: 'DocumentReference',
  id: 'note',
  status: 'current',
  subject,
  content: [{ attachment: { contentType: 'application/pdf', url: 'Binary/pdf', title: 'Note' } }],
};

beforeEach(() => {
  world = new World();
  progress = [];
  world.portal = {
    Observation: [lab('lead', { encounter: { reference: 'Encounter/visit' } })],
    Encounter: [visit],
    Practitioner: [{ resourceType: 'Practitioner', id: 'doc', name: [{ text: 'Dr. Example' }] }],
    DocumentReference: [note],
  };
  world.files = { pdf: '%PDF made up' };
});

describe('bringing records in', () => {
  it('saves them for the member, linked to each other, with their files', async () => {
    expect(await run()).toEqual({
      added: 4,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      problems: [],
      signInEnded: false,
    });
    const saved = world.one<Observation>('Observation');
    expect(saved.subject?.reference).toBe('Patient/jane');
    const encounter = world.one<Encounter>('Encounter');
    expect(saved.encounter?.reference).toBe(`Encounter/${encounter.id ?? ''}`);
    expect(encounter.participant?.[0]?.individual?.reference).toBe(
      `Practitioner/${world.one('Practitioner').id ?? ''}`,
    );
    expect(parseSourceUri(saved.meta?.source ?? '')).toEqual({ plugin: 'epic', origin: FHIR });
    expect(world.one<DocumentReference>('DocumentReference').content[0]?.attachment.url).toBe(
      'Binary/file1',
    );
    expect(world.uploads).toEqual([
      { body: '%PDF made up', type: 'application/pdf', for: 'Patient/jane' },
    ]);
    expect(progress[0]).toEqual({ step: 'reading' });
    expect(progress.at(-1)).toEqual({ step: 'saving', done: 4, total: 4 });
  });

  it('adds no copies the second time, updates what changed, and keeps hidden records hidden', async () => {
    await run();
    const { transactions } = world;
    const before = world.one<Observation>('Observation');
    before.meta = { ...before.meta, tag: [HIDDEN_TAG] };
    expect(await run()).toMatchObject({ added: 0, updated: 0, unchanged: 4 });
    expect(world.transactions).toBe(transactions);
    expect(world.uploads).toHaveLength(1);

    world.portal.Observation = [
      lab('lead', { status: 'corrected', encounter: { reference: 'Encounter/visit' } }),
    ];
    expect(await run()).toMatchObject({ added: 0, updated: 1, unchanged: 3 });
    const after = world.one<Observation>('Observation');
    expect(after.id).toBe(before.id);
    expect(after.status).toBe('corrected');
    expect(after.meta?.tag).toEqual([HIDDEN_TAG]);
  });

  it.each(['refuse', 'refuseAll'] as const)(
    'leaves out only a refused record (%s)',
    async (how) => {
      world.portal.Encounter = [];
      world.portal.Observation = [
        ...Array.from({ length: 150 }, (_, i) => lab(`ok${String(i)}`)),
        lab('bad'),
        lab('panel', { hasMember: [{ reference: 'Observation/bad', display: 'Odd one' }] }),
      ];
      world[how].add('bad');
      const result = await run();
      expect(result).toMatchObject({
        added: 152,
        problems: [{ type: 'Observation', reason: 'not-saved' }],
      });
      // What pointed to it says its name, and points nowhere.
      expect(world.one<Observation>('Observation', 'panel').hasMember).toEqual([
        { display: 'Odd one' },
      ]);
      expect(progress.at(-1)).toMatchObject({ done: 153, total: 153 });
      // The next time tries only the odd one again.
      expect(await run()).toMatchObject({ added: 0, updated: 0, unchanged: 152 });
      expect(world.saved.filter((r) => r.resourceType === 'Observation')).toHaveLength(151);
    },
  );

  it('leaves nothing pointing to a refused record, even one that pointed back', async () => {
    const problem: Condition = {
      resourceType: 'Condition',
      id: 'bad',
      subject,
      encounter: { reference: 'Encounter/visit' },
    };
    world.portal.Condition = [problem];
    world.portal.Encounter = [
      { ...visit, diagnosis: [{ condition: { reference: 'Condition/bad', display: 'Cough' } }] },
    ];
    world.refuse.add('bad');
    expect(await run()).toMatchObject({
      added: 4,
      problems: [{ type: 'Condition', reason: 'not-saved' }],
    });
    const encounter = world.one<Encounter>('Encounter');
    expect(encounter.diagnosis).toEqual([{ condition: { display: 'Cough' } }]);
    const ids = new Set(world.saved.map((r) => `${r.resourceType}/${r.id ?? ''}`));
    expect(ids).toContain(encounter.participant?.[0]?.individual?.reference);
    const targets = world.saved
      .filter((r): r is Provenance => r.resourceType === 'Provenance')
      .flatMap((p) => p.target.map((t) => t.reference ?? ''));
    expect(targets).toHaveLength(4);
    expect(targets.filter((t) => !ids.has(t))).toEqual([]);
  });

  it('keeps the saved copy, and what points to it, when the server refuses a change', async () => {
    await run();
    world.portal.Encounter = [{ ...visit, status: 'cancelled' }];
    world.portal.Observation = [
      lab('lead', { status: 'corrected', encounter: { reference: 'Encounter/visit' } }),
    ];
    world.refuse.add('visit');
    expect(await run()).toMatchObject({
      updated: 1,
      problems: [{ type: 'Encounter', reason: 'not-saved' }],
    });
    const encounter = world.one<Encounter>('Encounter');
    expect(encounter.status).toBe('finished');
    expect(world.one<Observation>('Observation').encounter?.reference).toBe(
      `Encounter/${encounter.id ?? ''}`,
    );
  });

  it('saves a document without its file when that can’t be had, and gets it next time', async () => {
    world.files.pdf = 503;
    expect(await run()).toMatchObject({
      added: 4,
      problems: [{ type: 'DocumentReference', reason: 'file-missing' }],
    });
    const attachment = () =>
      world.one<DocumentReference>('DocumentReference').content[0]?.attachment;
    expect(attachment()).toEqual({ contentType: 'application/pdf', title: 'Note' });

    expect(await run()).toMatchObject({ updated: 0, unchanged: 4 });
    world.files.pdf = '%PDF at last';
    expect(await run()).toMatchObject({ updated: 1, unchanged: 3, problems: [] });
    expect(attachment()?.url).toBe('Binary/file1');
  });

  it('never saves what the plugin may not add, or records about someone else', async () => {
    world.portal.Encounter = [];
    world.portal.Practitioner = [];
    world.portal.DocumentReference = [];
    world.portal.Observation = [
      lab('mine'),
      lab('theirs', { subject: { reference: 'Patient/other' } }),
      // Listed as a lab, but isn't one: the reader drops it.
      { resourceType: 'AccessPolicy', id: 'sneaky' },
    ];
    expect(await run()).toMatchObject({ added: 1, skipped: 1 });
    expect(world.saved.map((r) => r.resourceType).sort()).toEqual(['Observation', 'Provenance']);
  });

  it('signs in again when the login runs out, and waits when the server is busy', async () => {
    world.trouble = [401, 429];
    expect(await run()).toMatchObject({ added: 4 });
    expect(world.signIns).toBe(2);
  });

  it('stops on a real server problem or when disconnected, and picks up later', async () => {
    world.trouble = [500];
    await expect(run()).rejects.toThrow('HTTP 500');
    const stop = new AbortController();
    stop.abort();
    await expect(run(stop.signal)).rejects.toThrow(/abort/i);
    expect(world.saved).toEqual([]);
    expect(await run()).toMatchObject({ added: 4 });
  });
});
