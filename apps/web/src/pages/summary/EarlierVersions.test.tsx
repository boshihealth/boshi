import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type {
  Bundle,
  DocumentReference,
  MedicationRequest,
  Observation,
  Patient,
  Procedure,
  SearchParameter,
} from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { LabResultModal } from '../../logs/LabResultModal.tsx';
import { labResult } from '../../logs/labs.ts';
import { fileResponse, renderMemberPage, renderWithProviders } from '../../test-utils.tsx';
import { DocumentViewer } from '../member/DocumentViewer.tsx';
import { SummaryPage } from './SummaryPage.tsx';
import { loadEntryChanges } from './versions.ts';

const EPIC = sourceUri('epic', 'https://fhir.example.org/R4');

async function setup() {
  const medplum = new MockClient();
  const patient = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
  });
  const subject = { reference: `Patient/${patient.id}` };
  const med = await medplum.createResource<MedicationRequest>({
    resourceType: 'MedicationRequest',
    status: 'active',
    intent: 'order',
    subject,
    medicationCodeableConcept: { text: 'Cetirizine' },
    dosageInstruction: [{ text: '5 mg daily' }],
    meta: { source: EPIC },
  });
  return { medplum, patient, subject, med, user: userEvent.setup() };
}

const see = () => screen.findByRole('button', { name: 'See earlier versions' });

describe('Earlier versions', () => {
  beforeAll(() => {
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });

  it('shows what a portal changed in a medicine', async () => {
    const { medplum, patient, med, user } = await setup();
    await medplum.updateResource({ ...med, dosageInstruction: [{ text: '10 mg daily' }] });
    renderMemberPage(<SummaryPage />, { medplum, memberId: patient.id });
    await user.click(await screen.findByRole('button', { name: 'Cetirizine, details' }));
    await user.click(await see());
    const versions = within(await screen.findByRole('region', { name: 'Earlier versions' }));
    expect(versions.getByText('Before: 5 mg daily')).toBeDefined();
    expect(versions.getByText('After: 10 mg daily')).toBeDefined();
    expect(versions.getByText(/^First saved in Boshi/)).toBeDefined();
    expect(versions.queryByRole('button')).toBeNull();
  });

  it('says so when nothing changed, and can try again after an error', async () => {
    const { medplum, patient, user } = await setup();
    const read = vi.spyOn(medplum, 'readHistory').mockRejectedValueOnce(new Error('offline'));
    renderMemberPage(<SummaryPage />, { medplum, memberId: patient.id });
    await user.click(await screen.findByRole('button', { name: 'Cetirizine, details' }));
    // Nothing is read until someone asks.
    expect(read).not.toHaveBeenCalled();
    await user.click(await see());
    await screen.findByText(/We couldn't load the earlier versions/);
    await user.click(await see());
    await screen.findByText(/Nothing Boshi shows here has changed/);
  });

  it("includes a logged visit's procedures, also ones since dropped", async () => {
    const { medplum, subject } = await setup();
    const manual = { source: sourceUri('manual') };
    const encounter = await medplum.createResource({
      resourceType: 'Encounter',
      status: 'finished',
      class: { code: 'AMB' },
      type: [
        {
          coding: [
            { system: 'https://boshihealth.com/fhir/CodeSystem/visit-type', code: 'dental-visit' },
          ],
        },
      ],
      subject,
      meta: manual,
    });
    const cleaning = await medplum.createResource<Procedure>({
      resourceType: 'Procedure',
      status: 'completed',
      subject,
      encounter: { reference: `Encounter/${encounter.id}` },
      code: { text: 'Cleaning' },
      meta: manual,
    });
    await medplum.updateResource({ ...cleaning, status: 'entered-in-error' });
    // The mock saves everything at once; put the edit on a later day.
    const readHistory = medplum.readHistory.bind(medplum);
    vi.spyOn(medplum, 'readHistory').mockImplementation(((type: 'Procedure', id: string) =>
      readHistory(type, id).then((bundle) => ({
        ...bundle,
        entry: bundle.entry?.map((e) => ({
          ...e,
          resource: e.resource && {
            ...e.resource,
            meta: {
              ...e.resource.meta,
              lastUpdated:
                e.resource.status === 'entered-in-error'
                  ? '2026-11-05T12:00:00Z'
                  : '2026-11-01T12:00:00Z',
            },
          },
        })),
      }))) as unknown as typeof medplum.readHistory);
    const { changes } = await loadEntryChanges(medplum, encounter);
    expect(changes.map((c) => c.facts)).toEqual([[{ label: 'What was done', before: 'Cleaning' }]]);
  });

  it('opens the file a document had before, and goes back', async () => {
    const { medplum, subject, user } = await setup();
    const doc = await medplum.createResource<DocumentReference>({
      resourceType: 'DocumentReference',
      status: 'current',
      subject,
      description: 'Visit note',
      content: [{ attachment: { url: 'Binary/old', contentType: 'text/plain' } }],
      meta: { source: EPIC },
    });
    const updated = await medplum.updateResource<DocumentReference>({
      ...doc,
      content: [{ attachment: { url: 'Binary/new', contentType: 'text/plain' } }],
    });
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(medplum, 'downloadResponse').mockImplementation((url) =>
      Promise.resolve(
        fileResponse(
          new Blob([String(url).includes('old') ? 'Old words' : 'New words'], {
            type: 'text/plain',
          }),
        ),
      ),
    );
    renderWithProviders(
      <DocumentViewer
        doc={updated}
        memberName="Jane Doe"
        onClose={() => undefined}
        onEdit={() => undefined}
      />,
      { medplum },
    );
    await screen.findByText('New words');
    await user.click(await see());
    await screen.findByText('A new copy of the file was saved.');
    await user.click(screen.getByRole('button', { name: 'Open the version before this' }));
    await screen.findByText('Old words');
    expect(screen.getByText('This is an earlier version')).toBeDefined();
    // Only the current version can be changed.
    expect(screen.queryByText(/can only be changed there/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Back to the current version' }));
    await screen.findByText('New words');
    await waitFor(() => {
      expect(screen.queryByText('This is an earlier version')).toBeNull();
    });
  });

  it('shows what a corrected lab result said before', async () => {
    const { medplum, subject, user } = await setup();
    const first = await medplum.createResource<Observation>({
      resourceType: 'Observation',
      status: 'final',
      subject,
      code: { text: 'Potassium' },
      valueQuantity: { value: 6.1, unit: 'mmol/L' },
      effectiveDateTime: '2026-11-01',
    });
    const corrected = await medplum.updateResource<Observation>({
      ...first,
      status: 'corrected',
      valueQuantity: { value: 4.1, unit: 'mmol/L' },
    });
    const steady = await medplum.createResource<Observation>({
      ...first,
      id: undefined,
      effectiveDateTime: '2026-10-01',
    });
    renderWithProviders(
      <LabResultModal
        history={[corrected, steady].flatMap((o) => labResult(o) ?? [])}
        onClose={() => undefined}
      />,
      { medplum },
    );
    // Only the corrected result offers it.
    await user.click(await see());
    await screen.findByText('Before: 6.1 mmol/L');
    expect(screen.getByText('After: 4.1 mmol/L')).toBeDefined();
  });
});
