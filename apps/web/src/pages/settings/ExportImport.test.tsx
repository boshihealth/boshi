import { sourceUri } from '@boshi/fhir-model';
import { parseRecordsFile } from '@boshi/phr';
import {
  badRequest,
  contentTooLarge,
  indexSearchParameterBundle,
  indexStructureDefinitionBundle,
  OperationOutcomeError,
  type MedplumClient,
} from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type {
  Bundle,
  DocumentReference,
  Observation,
  Patient,
  SearchParameter,
  StructureDefinition,
} from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MembersProvider } from '../../members/MembersContext.tsx';
import { fileResponse, renderWithProviders } from '../../test-utils.tsx';
import { exportRecords } from '../../transfer/export-records.ts';
import { saveFile } from '../../transfer/files.ts';
import { importRecords } from '../../transfer/import-records.ts';
import { ExportImport } from './ExportImport.tsx';

vi.mock('../../transfer/files.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../transfer/files.ts')>()),
  saveFile: vi.fn(),
}));

const NO_CACHE = { cache: 'no-cache' as const };
const MANUAL = sourceUri('manual');

const addMember = (medplum: MedplumClient, given: string, birthDate: string) =>
  medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: [given], family: 'Doe' }],
    birthDate,
  });

/** A member with a doctor (and their role), a visit, a weight and a scanned document. */
async function household() {
  const medplum = new MockClient();
  const jane = await addMember(medplum, 'Jane', '2018-04-30');
  const subject = { reference: `Patient/${jane.id}` };
  const doctor = await medplum.createResource({
    resourceType: 'Practitioner',
    meta: { source: MANUAL },
    name: [{ text: 'Dr. Lin' }],
  });
  const practitioner = { reference: `Practitioner/${doctor.id}`, display: 'Dr. Lin' };
  await medplum.createResource({
    resourceType: 'PractitionerRole',
    meta: { source: MANUAL },
    practitioner,
    specialty: [{ text: 'Pediatrics' }],
  });
  const visit = await medplum.createResource({
    resourceType: 'Encounter',
    meta: { source: MANUAL },
    status: 'finished',
    class: { code: 'AMB' },
    subject,
    participant: [{ individual: practitioner }],
  });
  await medplum.createResource<Observation>({
    resourceType: 'Observation',
    meta: { source: MANUAL },
    status: 'final',
    code: { text: 'Weight' },
    subject,
    encounter: { reference: `Encounter/${visit.id}` },
    valueQuantity: { value: 20, unit: 'kg' },
  });
  await medplum.createResource<DocumentReference>({
    resourceType: 'DocumentReference',
    meta: { source: MANUAL },
    status: 'current',
    subject,
    content: [
      { attachment: { url: 'Binary/scan', contentType: 'application/pdf', title: 'scan.pdf' } },
    ],
  });
  vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(
    fileResponse(new Blob(['%PDF'], { type: 'application/pdf' })),
  );
  return { medplum, jane };
}

/** Makes the server refuse visits: on their own, as Medplum does, or with their whole batch. */
function refuseVisits(medplum: MockClient, whole = false) {
  const real = medplum.executeBatch.bind(medplum);
  vi.spyOn(medplum, 'executeBatch').mockImplementation(async (bundle) => {
    const entry = bundle.entry ?? [];
    const refused = entry.map((e) => e.resource?.resourceType === 'Encounter');
    if (!refused.includes(true)) {
      return real(bundle);
    }
    if (whole) {
      throw new OperationOutcomeError(contentTooLarge('Too big'));
    }
    const reply = await real({ ...bundle, entry: entry.filter((_, i) => !refused[i]) });
    const others = [...(reply.entry ?? [])];
    return {
      ...reply,
      entry: refused.map((no) => (no ? { response: { status: '400' } } : (others.shift() ?? {}))),
    };
  });
}

const count = async (medplum: MedplumClient, type: 'Observation' | 'Encounter', p: Patient) =>
  (await medplum.searchResources(type, { patient: `Patient/${p.id ?? ''}` }, NO_CACHE)).length;

describe('Export and import', () => {
  beforeAll(() => {
    // Without the type definitions, MockClient can't search most types by identifier.
    for (const name of ['types', 'resources']) {
      indexStructureDefinitionBundle(
        readJson(`fhir/r4/profiles-${name}.json`) as Bundle<StructureDefinition>,
      );
    }
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });
  beforeEach(() => {
    vi.mocked(saveFile).mockClear();
  });

  it('moves a record to another household whole, and adds no copies the second time', async () => {
    const { medplum: from, jane } = await household();
    const { bundle, count: exported } = await exportRecords(from, [jane]);
    expect(exported).toBe(5);

    const to = new MockClient();
    const newJane = await addMember(to, 'Jane', '2018-04-30');
    const upload = vi.spyOn(to, 'createAttachment');
    const file = parseRecordsFile(JSON.stringify(bundle));
    const request = { file, fileName: 'jane.json', member: newJane };
    expect(await importRecords(to, request)).toEqual({
      added: 5,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      notSaved: [],
    });
    const patient = `Patient/${newJane.id}`;
    const [weight] = await to.searchResources('Observation', { patient }, NO_CACHE);
    const [visit] = await to.searchResources('Encounter', { patient }, NO_CACHE);
    expect(weight).toMatchObject({
      meta: { source: MANUAL },
      valueQuantity: { value: 20, unit: 'kg' },
      encounter: { reference: `Encounter/${visit?.id ?? ''}` },
    });
    const doctor = await to.readReference(visit?.participant?.[0]?.individual ?? {});
    expect(doctor).toMatchObject({ resourceType: 'Practitioner', name: [{ text: 'Dr. Lin' }] });
    const [document] = await to.searchResources('DocumentReference', { patient }, NO_CACHE);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(document?.content[0]?.attachment.data).toBeUndefined();
    expect(document?.content[0]?.attachment.url).toBeTruthy();

    expect(await importRecords(to, request)).toMatchObject({ added: 0, updated: 0, unchanged: 5 });
    expect(await count(to, 'Observation', newJane)).toBe(1);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('puts back only what is missing when imported into the same household', async () => {
    const { medplum, jane } = await household();
    const { bundle } = await exportRecords(medplum, [jane]);
    const [weight] = await medplum.searchResources(
      'Observation',
      { patient: `Patient/${jane.id}` },
      NO_CACHE,
    );
    await medplum.deleteResource('Observation', weight?.id ?? '');
    const file = parseRecordsFile(JSON.stringify(bundle));
    expect(await importRecords(medplum, { file, fileName: 'f', member: jane })).toMatchObject({
      added: 1,
      unchanged: 4,
    });
  });

  it("never changes another member's records when a file is imported for the wrong one", async () => {
    const { medplum: from, jane } = await household();
    const { bundle } = await exportRecords(from, [jane]);
    const file = parseRecordsFile(JSON.stringify(bundle));
    const to = new MockClient();
    const first = await addMember(to, 'Jane', '2018-04-30');
    const second = await addMember(to, 'Sam', '2016-01-01');
    await importRecords(to, { file, fileName: 'f', member: first });
    await importRecords(to, { file, fileName: 'f', member: second });
    expect(await count(to, 'Encounter', first)).toBe(1);
    expect(await count(to, 'Encounter', second)).toBe(1);
  });

  it.each([false, true])('leaves out only a refused record (whole batch: %s)', async (whole) => {
    const { medplum: from, jane } = await household();
    const { bundle } = await exportRecords(from, [jane]);
    const to = new MockClient();
    const member = await addMember(to, 'Jane', '2018-04-30');
    refuseVisits(to, whole);
    const upload = vi.spyOn(to, 'createAttachment');
    const file = parseRecordsFile(JSON.stringify(bundle));
    const request = { file, fileName: 'f', member };
    expect(await importRecords(to, request)).toMatchObject({ added: 4, notSaved: ['Encounter'] });
    expect(upload).toHaveBeenCalledTimes(1);
    const patient = `Patient/${member.id}`;
    const [weight] = await to.searchResources('Observation', { patient }, NO_CACHE);
    expect(weight?.encounter).toEqual({ display: 'Not in the imported file' });
    expect(await importRecords(to, request)).toMatchObject({ added: 0, updated: 0, unchanged: 4 });
  });

  it('stops when the server has trouble, instead of calling the records bad', async () => {
    const { medplum: from, jane } = await household();
    const { bundle } = await exportRecords(from, [jane]);
    const to = new MockClient();
    const member = await addMember(to, 'Jane', '2018-04-30');
    // What the client makes of a gateway's "502 Bad Gateway" page.
    const outage = new OperationOutcomeError(badRequest('Unknown error'));
    vi.spyOn(to, 'executeBatch').mockRejectedValue(outage);
    const file = parseRecordsFile(JSON.stringify(bundle));
    await expect(importRecords(to, { file, fileName: 'f', member })).rejects.toBe(outage);
  });

  it('exports nothing if a document cannot be read', async () => {
    const { medplum, jane } = await household();
    vi.spyOn(medplum, 'downloadResponse').mockRejectedValue(new Error('offline'));
    await expect(exportRecords(medplum, [jane])).rejects.toThrow(/scan\.pdf/);
  });

  it('exports nothing if the server answers with an error page instead of the file', async () => {
    const { medplum, jane } = await household();
    const page = new Blob(['Cannot GET //storage/1'], { type: 'text/plain' });
    vi.spyOn(medplum, 'downloadResponse').mockResolvedValue(fileResponse(page, 404));
    await expect(exportRecords(medplum, [jane])).rejects.toThrow(/scan\.pdf/);
  });

  it('downloads the file for the person chosen', async () => {
    const user = userEvent.setup();
    const { medplum } = await household();
    renderWithProviders(
      <MembersProvider>
        <ExportImport />
      </MembersProvider>,
      { medplum },
    );
    await user.click(screen.getByRole('button', { name: 'Export records' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export records' });
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(within(dialog).getByText('Choose whose records to export.')).toBeDefined();
    await user.click(within(dialog).getByRole('textbox', { name: 'Whose records?' }));
    await user.click(await screen.findByRole('option', { name: 'Jane Doe', hidden: true }));
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(await screen.findByText(/Your file has 5 records/)).toBeDefined();
    const [text, name] = vi.mocked(saveFile).mock.calls[0] ?? [];
    expect(name).toMatch(/^boshi-jane-doe-\d{4}-\d\d-\d\d\.json$/);
    expect(parseRecordsFile(text ?? '').patients[0]?.name).toBe('Jane Doe');
  });

  it('shows whose records a file has, picks the same member, imports, and says what was left out', async () => {
    const user = userEvent.setup();
    const { medplum: from, jane } = await household();
    const { bundle } = await exportRecords(from, [jane]);
    const medplum = new MockClient();
    const member = await addMember(medplum, 'Jane', '2018-04-30');
    refuseVisits(medplum);
    renderWithProviders(
      <MembersProvider>
        <ExportImport />
      </MembersProvider>,
      { medplum },
    );
    await user.click(screen.getByRole('button', { name: 'Import records' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import records' });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) {
      throw new Error('No file input');
    }
    await user.upload(input, new File(['hello'], 'notes.txt'));
    expect(await within(dialog).findByText(/doesn't look like a FHIR file/)).toBeDefined();

    await user.upload(input, new File([JSON.stringify(bundle)], 'jane.json'));
    expect(
      await within(dialog).findByText('This file has records for Jane Doe, born Apr 30, 2018.'),
    ).toBeDefined();
    expect(within(dialog).getByRole('textbox', { name: 'Add them to' })).toHaveProperty(
      'value',
      'Jane Doe',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Added 4 records to Jane Doe.')).toBeDefined();
    expect(screen.getByText(/1 record couldn't be saved.*\(visits\)/)).toBeDefined();
    expect(await count(medplum, 'Observation', member)).toBe(1);
  });
});
