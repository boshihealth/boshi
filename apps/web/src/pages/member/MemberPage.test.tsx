import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle, type MedplumClient } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type { Bundle, DocumentReference, Patient, SearchParameter } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SAMPLE_CCD } from '../../member/sample-ccd.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { MemberPage } from './MemberPage.tsx';

async function setup(add?: (medplum: MedplumClient, patient: Patient) => Promise<unknown>) {
  const medplum = new MockClient();
  const patient = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
    birthDate: '2018-04-30',
  });
  await add?.(medplum, patient);
  renderWithProviders(<MemberPage />, {
    medplum,
    url: `/members/${patient.id}`,
    path: '/members/:id',
  });
  await screen.findByRole('heading', { name: 'Jane Doe' });
  return { medplum, patient, user: userEvent.setup() };
}

const subject = (patient: Patient) => ({ reference: `Patient/${patient.id ?? ''}` });

const doc = (patient: Patient, description: string, extra: Partial<DocumentReference> = {}) =>
  ({
    resourceType: 'DocumentReference',
    status: 'current',
    subject: subject(patient),
    description,
    type: { coding: [{ system: 'http://loinc.org', code: '11506-3' }] },
    date: '2026-01-01T10:00:00Z',
    content: [{ attachment: { url: 'Binary/x', contentType: 'application/pdf', title: 'a.pdf' } }],
    meta: { source: sourceUri('manual') },
    ...extra,
  }) satisfies DocumentReference;

describe('MemberPage', () => {
  beforeAll(() => {
    // MockClient knows few search parameters; load them all so searches by patient work.
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });

  it('shows who the member is and friendly empty sections', async () => {
    await setup();
    expect(screen.getByText(/Born Apr 30, 2018/)).toBeDefined();
    expect(screen.getByRole('link', { name: '← Back to family' }).getAttribute('href')).toBe('/');
    expect(screen.getByText(/No documents yet/)).toBeDefined();
    for (const label of [
      'Medicines',
      'Vaccines',
      'Allergies',
      'Conditions',
      'Glasses & contacts',
    ]) {
      expect(screen.getByRole('button', { name: new RegExp(label) })).toBeDefined();
    }
  });

  it('lists records newest first with where they came from', async () => {
    const { user } = await setup(async (medplum, patient) => {
      for (const [name, date] of [
        ['MMR', '2019-04-01'],
        ['Flu shot', '2025-10-12'],
      ] as const) {
        await medplum.createResource({
          resourceType: 'Immunization',
          status: 'completed',
          patient: subject(patient),
          vaccineCode: { text: name },
          occurrenceDateTime: date,
          meta: { source: sourceUri('epic', 'https://fhir.example.org/R4') },
        });
      }
    });
    await user.click(screen.getByRole('button', { name: /Vaccines/ }));
    const names = screen.getAllByText(/^(MMR|Flu shot)$/).map((el) => el.textContent);
    expect(names).toEqual(['Flu shot', 'MMR']);
    expect(screen.getAllByText('From Epic (fhir.example.org)')).toHaveLength(2);
  });

  it('hides replaced documents until asked', async () => {
    const { user } = await setup(async (medplum, patient) => {
      await medplum.createResource(doc(patient, 'New visit note'));
      await medplum.createResource(doc(patient, 'Old visit note', { status: 'superseded' }));
    });
    expect(screen.getByText('New visit note')).toBeDefined();
    expect(screen.queryByText('Old visit note')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show 1 older version' }));
    expect(screen.getByText('Old visit note')).toBeDefined();
    expect(screen.getByText(/Replaced by a newer version/)).toBeDefined();
  });

  it('uploads a PDF and files it under the chosen type', async () => {
    const { medplum, user } = await setup();
    await user.click(screen.getByRole('button', { name: 'Upload a document' }));
    const dialog = await screen.findByRole('dialog');
    const input = dialog.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) {
      throw new Error('no file input');
    }
    expect(input.accept).toContain('image/*');
    await user.upload(
      input,
      new File(['%PDF-1.7'], 'allergy-test.pdf', { type: 'application/pdf' }),
    );
    expect(within(dialog).getByText(/allergy-test\.pdf/)).toBeDefined();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Choose what kind of document this is.')).toBeDefined();

    await user.selectOptions(
      within(dialog).getByLabelText('What kind of document is it?'),
      'Lab report',
    );
    await user.type(within(dialog).getByLabelText('Title (optional)'), 'Allergy test');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await screen.findByText('Allergy test');
    const [saved] = await medplum.searchResources('DocumentReference', {}, { cache: 'no-cache' });
    expect(saved?.type?.coding?.[0]?.code).toBe('11502-2');
    expect(saved?.content[0]?.attachment).toMatchObject({
      contentType: 'application/pdf',
      title: 'allergy-test.pdf',
      size: 8,
    });
    expect(saved?.meta?.source).toBe(sourceUri('manual'));
  });

  it('recognises a CCD and fills in its type, title and date', async () => {
    const { medplum, user } = await setup();
    await user.click(screen.getByRole('button', { name: 'Upload a document' }));
    const dialog = await screen.findByRole('dialog');
    const input = dialog.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) {
      throw new Error('no file input');
    }
    await user.upload(input, new File([SAMPLE_CCD], 'summary.xml', { type: 'text/xml' }));
    await within(dialog).findByText(/This is a Continuity of Care Document/);
    const select = within(dialog).getByLabelText<HTMLSelectElement>('What kind of document is it?');
    expect(select.value).toBe('34133-9');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Title (optional)').value).toBe(
      'Jane Doe Health Summary',
    );

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await screen.findByText('Jane Doe Health Summary');
    const [saved] = await medplum.searchResources('DocumentReference', {}, { cache: 'no-cache' });
    expect(saved?.content[0]?.format?.code).toBe('urn:hl7-org:sdwg:ccda-structuredBody:2.1');
    expect(saved?.content[0]?.attachment.contentType).toBe('application/cda+xml');
    expect(saved?.context?.period?.start).toBe('2025-11-04');
  });

  it('shows a CCD as readable sections, without running anything in it', async () => {
    const { medplum, user } = await setup(async (m, patient) => {
      await m.createResource(
        doc(patient, 'Health summary', {
          content: [
            {
              attachment: { url: 'Binary/ccd', contentType: 'application/cda+xml', title: 'c.xml' },
            },
          ],
        }),
      );
    });
    const download = vi
      .spyOn(medplum, 'download')
      .mockResolvedValue(new Blob([SAMPLE_CCD], { type: 'application/cda+xml' }));
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();

    await user.click(screen.getByRole('button', { name: 'Open Health summary' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('heading', { name: 'Allergies' });
    expect(download).toHaveBeenCalledWith('Binary/ccd');
    expect(within(dialog).getByRole('cell', { name: 'Peanut' }).getAttribute('onclick')).toBeNull();
    expect(within(dialog).getByText('Amoxicillin 250 mg')).toBeDefined();
    expect(dialog.querySelector('script')).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Download a copy' })).toBeDefined();
  });

  it('saves a glasses prescription through the form', async () => {
    const { medplum, patient, user } = await setup();
    await user.click(screen.getByRole('button', { name: 'Add a glasses prescription' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Add the date of the prescription.')).toBeDefined();
    expect(within(dialog).getByText('Add the numbers for at least one eye.')).toBeDefined();

    await user.type(within(dialog).getByLabelText(/Date of the prescription/), '11/02/2026{Enter}');
    await user.type(within(dialog).getByLabelText('Eye doctor (optional)'), 'Dr. Ada Lee');
    const [rightSphere] = within(dialog).getAllByLabelText('Sphere (SPH)');
    if (!rightSphere) {
      throw new Error('no sphere field');
    }
    await user.type(rightSphere, '-1.25');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const [saved] = await medplum.searchResources('VisionPrescription', {}, { cache: 'no-cache' });
    expect(saved?.dateWritten).toBe('2026-11-02');
    expect(saved?.lensSpecification).toEqual([
      expect.objectContaining({ eye: 'right', sphere: -1.25 }),
    ]);
    expect(
      await medplum.searchResources(
        'QuestionnaireResponse',
        { subject: `Patient/${patient.id}` },
        { cache: 'no-cache' },
      ),
    ).toHaveLength(1);
    const provenance = await medplum.searchResources(
      'Provenance',
      { target: `VisionPrescription/${saved?.id ?? ''}` },
      { cache: 'no-cache' },
    );
    expect(provenance).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /Glasses & contacts/ }));
    expect(screen.getByText('Glasses prescription')).toBeDefined();
  });
});
