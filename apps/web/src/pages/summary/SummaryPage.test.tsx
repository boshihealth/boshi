import { NEEDS_REVIEW_TAG, sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle, type MedplumClient } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type {
  Bundle,
  MedicationRequest,
  Observation,
  Patient,
  SearchParameter,
} from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderMemberPage } from '../../test-utils.tsx';
import { SummaryPage } from './SummaryPage.tsx';

async function setup(add?: (medplum: MedplumClient, patient: Patient) => Promise<unknown>) {
  const medplum = new MockClient();
  const patient = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
    birthDate: '2018-04-30',
  });
  const other = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Kenji'], family: 'Doe' }],
  });
  await add?.(medplum, patient);
  // Another member's record, which must never show on Jane's summary.
  await medplum.createResource({
    resourceType: 'Immunization',
    status: 'completed',
    patient: { reference: `Patient/${other.id}` },
    vaccineCode: { text: "Kenji's vaccine" },
    occurrenceDateTime: '2025-01-01',
  });
  renderMemberPage(<SummaryPage />, { medplum, memberId: patient.id });
  await screen.findByRole('heading', { name: 'Health summary' });
  await screen.findByRole('region', { name: 'Medications' });
  return { medplum, patient, user: userEvent.setup() };
}

const subject = (patient: Patient) => ({ reference: `Patient/${patient.id ?? ''}` });

const region = (name: string) => screen.getByRole('region', { name });

const NO_CACHE = { cache: 'no-cache' as const };

async function openForm(user: ReturnType<typeof userEvent.setup>, button: string) {
  await user.click(screen.getByRole('button', { name: button }));
  return screen.findByRole('dialog');
}

async function closed() {
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });
}

describe('SummaryPage', () => {
  beforeAll(() => {
    // MockClient knows few search parameters; load them all so searches by patient work.
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });

  it('shows who the member is and friendly empty sections', async () => {
    await setup();
    expect(screen.getByText(/Jane Doe · \d+ years old · Born Apr 30, 2018/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Add blood type' })).toBeDefined();
    for (const [section, add] of [
      ['Medications', 'Add medication'],
      ['Conditions', 'Add condition'],
      ['Allergies', 'Add allergy'],
      ['Procedures', 'Add procedure'],
      ['Immunizations', 'Add vaccine'],
      ['Eye prescription', 'Add prescription'],
    ] as const) {
      expect(within(region(section)).getByRole('button', { name: add })).toBeDefined();
    }
    expect(within(region('Medications')).getByText(/No medications yet/)).toBeDefined();
    expect(screen.queryByText("Kenji's vaccine")).toBeNull();
    expect(screen.queryByText(/Documents/)).toBeNull();
  });

  it('lists items with badges, current first, and opens their details', async () => {
    const { user } = await setup(async (medplum, patient) => {
      const med = (name: string, status: MedicationRequest['status'], authoredOn: string) =>
        medplum.createResource<MedicationRequest>({
          resourceType: 'MedicationRequest',
          status,
          intent: 'plan',
          subject: subject(patient),
          medicationCodeableConcept: { text: name },
          dosageInstruction: [{ text: '1 softgel daily' }],
          authoredOn,
          meta: { source: sourceUri('manual') },
        });
      await med('Old antibiotic', 'stopped', '2026-11-01');
      await med('Vitamin D3', 'active', '2024-01-01');
      await medplum.createResource({
        resourceType: 'AllergyIntolerance',
        patient: subject(patient),
        code: { text: 'Penicillin' },
        reaction: [{ manifestation: [{ text: 'Hives' }], severity: 'severe' }],
        meta: { source: sourceUri('epic', 'https://fhir.example.org/R4'), tag: [NEEDS_REVIEW_TAG] },
      });
      await medplum.createResource({
        resourceType: 'Condition',
        subject: subject(patient),
        code: { text: 'Mistake' },
        verificationStatus: { coding: [{ code: 'entered-in-error' }] },
      });
    });
    const meds = within(region('Medications'));
    // What has ended is folded away until asked for.
    expect(meds.queryByText('Old antibiotic')).toBeNull();
    await user.click(meds.getByRole('button', { name: 'Hidden and past (1)' }));
    const titles = meds.getAllByText(/^(Old antibiotic|Vitamin D3)$/).map((el) => el.textContent);
    expect(titles).toEqual(['Vitamin D3', 'Old antibiotic']);
    expect(meds.getByText('Active')).toBeDefined();
    expect(meds.getByText('Ended')).toBeDefined();

    const allergies = within(region('Allergies'));
    expect(allergies.getByText('Severe')).toBeDefined();
    expect(allergies.getByText('Check this')).toBeDefined();
    expect(allergies.getByText('From Epic (fhir.example.org)')).toBeDefined();
    expect(screen.queryByText('Mistake')).toBeNull();

    await user.click(allergies.getByRole('button', { name: 'Penicillin, details' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('What happens')).toBeDefined();
    expect(within(sheet).getByText('Hives')).toBeDefined();
    expect(within(sheet).getByText('Where it came from')).toBeDefined();
    expect(within(sheet).getByText(/didn't fully match/)).toBeDefined();
  });

  it('adds a medication through the form', async () => {
    const { medplum, patient, user } = await setup();
    const dialog = await openForm(user, 'Add medication');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Add the name of the medicine.')).toBeDefined();

    await user.type(within(dialog).getByLabelText(/Medicine name/), 'Vitamin D3 2000 IU');
    await user.type(
      within(dialog).getByLabelText('Dose and how to take it (optional)'),
      '1 softgel daily',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();

    await within(region('Medications')).findByText('Vitamin D3 2000 IU');
    const [saved] = await medplum.searchResources('MedicationRequest', {}, { cache: 'no-cache' });
    expect(saved).toMatchObject({
      status: 'active',
      reportedBoolean: true,
      requester: { reference: `Patient/${patient.id}` },
      meta: { source: sourceUri('manual') },
    });
    const provenance = await medplum.searchResources(
      'Provenance',
      { target: `MedicationRequest/${saved?.id ?? ''}` },
      { cache: 'no-cache' },
    );
    expect(provenance).toHaveLength(1);
    expect(
      await medplum.searchResources(
        'QuestionnaireResponse',
        { subject: `Patient/${patient.id}` },
        { cache: 'no-cache' },
      ),
    ).toHaveLength(1);
  });

  it('adds a vaccine with its CVX code', async () => {
    const { medplum, patient, user } = await setup();
    const dialog = await openForm(user, 'Add vaccine');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Add the date it was given.')).toBeDefined();
    await user.type(
      within(dialog).getByRole('textbox', { name: /Vaccine/ }),
      'MMR (measles, mumps, rubella)',
    );
    await user.type(within(dialog).getByLabelText(/Date given/), '04/01/2019{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await within(region('Immunizations')).findByText('MMR (measles, mumps, rubella)');
    const [saved] = await medplum.searchResources(
      'Immunization',
      { patient: `Patient/${patient.id}` },
      { cache: 'no-cache' },
    );
    expect(saved?.vaccineCode.coding?.[0]?.code).toBe('03');
    expect(saved?.occurrenceDateTime).toBe('2019-04-01');
  });

  it('saves an allergy with a severity but no reaction: optional fields never block', async () => {
    const { medplum, user } = await setup();
    const dialog = await openForm(user, 'Add allergy');
    expect(within(dialog).queryByText(/Still allergic/)).toBeNull();
    await user.type(within(dialog).getByLabelText(/Allergic to/), 'Peanuts');
    await user.click(within(dialog).getByRole('radio', { name: 'Severe' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await within(region('Allergies')).findByText('Peanuts');
    expect(within(region('Allergies')).getByText('Severe')).toBeDefined();
    expect(within(region('Allergies')).getByText('Active')).toBeDefined();
    const [saved] = await medplum.searchResources('AllergyIntolerance', {}, { cache: 'no-cache' });
    expect(saved?.reaction?.[0]?.severity).toBe('severe');
  });

  it('adds a condition with start and end dates, shown as ended', async () => {
    const { medplum, user } = await setup();
    const dialog = await openForm(user, 'Add condition');
    expect(within(dialog).queryByText(/still going on\?/i)).toBeNull();
    await user.type(within(dialog).getByLabelText(/^Condition/), 'Broken arm');
    await user.type(within(dialog).getByLabelText(/^Start date/), '06/01/2025{Enter}');
    await user.type(within(dialog).getByLabelText(/^End date/), '05/01/2025{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText("The end date can't be before the start date.")).toBeDefined();
    await user.clear(within(dialog).getByLabelText(/^End date/));
    await user.type(within(dialog).getByLabelText(/^End date/), '08/01/2025{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await user.click(
      await within(region('Conditions')).findByRole('button', { name: 'Hidden and past (1)' }),
    );
    await within(region('Conditions')).findByText('Broken arm');
    expect(within(region('Conditions')).getByText('Ended Aug 1, 2025')).toBeDefined();
    const [saved] = await medplum.searchResources('Condition', {}, { cache: 'no-cache' });
    expect(saved?.clinicalStatus?.coding?.[0]?.code).toBe('resolved');
    expect(saved?.abatementDateTime).toBe('2025-08-01');
  });

  it('edits a medication in place, keeping its history and form response', async () => {
    const { medplum, patient, user } = await setup();
    let dialog = await openForm(user, 'Add medication');
    await user.type(within(dialog).getByLabelText(/Medicine name/), 'Amoxicillin');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    const meds = within(region('Medications'));
    await user.click(await meds.findByRole('button', { name: 'Amoxicillin, details' }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }));

    dialog = await screen.findByRole('dialog', { name: 'Edit medication' });
    expect(within(dialog).getByLabelText(/Medicine name/)).toHaveProperty('value', 'Amoxicillin');
    await user.type(within(dialog).getByLabelText(/^End date/), '12/01/2026{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await user.click(await meds.findByRole('button', { name: 'Hidden and past (1)' }));
    await meds.findByText('Ended Dec 1, 2026');

    const all = await medplum.searchResources('MedicationRequest', {}, { cache: 'no-cache' });
    expect(all).toHaveLength(1);
    const [saved] = all;
    expect(saved?.status).toBe('stopped');
    expect(saved?.meta?.versionId).not.toBe('1');
    const history = await medplum.readHistory('MedicationRequest', saved?.id ?? '');
    expect(history.entry?.length).toBe(2);
    const responses = await medplum.searchResources(
      'QuestionnaireResponse',
      { subject: `Patient/${patient.id}` },
      NO_CACHE,
    );
    expect(responses).toHaveLength(1);
    expect(responses[0]?.item?.find((i) => i.linkId === 'end')?.answer?.[0]?.valueDate).toBe(
      '2026-12-01',
    );
    const provenance = await medplum.searchResources(
      'Provenance',
      { target: `MedicationRequest/${saved?.id ?? ''}` },
      NO_CACHE,
    );
    expect(provenance.map((p) => p.activity?.coding?.[0]?.code).sort()).toEqual([
      'CREATE',
      'UPDATE',
    ]);
  });

  it('removes an entry after asking, keeping it as entered in error', async () => {
    const { medplum, patient, user } = await setup();
    const dialog = await openForm(user, 'Add allergy');
    await user.type(within(dialog).getByLabelText(/Allergic to/), 'Cats');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    const allergies = within(region('Allergies'));
    await user.click(await allergies.findByRole('button', { name: 'Cats, details' }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    expect(within(sheet).getByText('Remove Cats?')).toBeDefined();
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(within(sheet).queryByText('Remove Cats?')).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(allergies.queryByText('Cats')).toBeNull();
    });
    await allergies.findByText('No allergies recorded.');
    const [saved] = await medplum.searchResources('AllergyIntolerance', {}, NO_CACHE);
    expect(saved?.verificationStatus?.coding?.[0]?.code).toBe('entered-in-error');
    expect(saved?.clinicalStatus).toBeUndefined();
    const [response] = await medplum.searchResources(
      'QuestionnaireResponse',
      { subject: `Patient/${patient.id}` },
      NO_CACHE,
    );
    expect(response?.status).toBe('entered-in-error');
  });

  it("lets the family hide, but not edit, a portal's record", async () => {
    const { medplum, user } = await setup(async (m, patient) => {
      await m.createResource({
        resourceType: 'Condition',
        subject: subject(patient),
        code: { text: 'Hay fever' },
        meta: { source: sourceUri('epic', 'https://fhir.example.org/R4') },
      });
    });
    const conditions = within(region('Conditions'));
    await user.click(conditions.getByRole('button', { name: 'Hay fever, details' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: 'Remove' })).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Hide from summary' }));
    await user.click(within(sheet).getByRole('button', { name: 'Hide' }));
    await conditions.findByText('Nothing current.');
    const [saved] = await medplum.searchResources('Condition', {}, NO_CACHE);
    expect(saved?.code?.text).toBe('Hay fever');
    expect(saved?.meta?.tag?.some((t) => t.code === 'hidden')).toBe(true);

    // Hidden, not gone: it waits under "Hidden and past" and can come back.
    await user.click(conditions.getByRole('button', { name: 'Hidden and past (1)' }));
    expect(conditions.getByText('Hidden')).toBeDefined();
    await user.click(conditions.getByRole('button', { name: 'Hay fever, details' }));
    const again = await screen.findByRole('dialog');
    expect(within(again).queryByRole('button', { name: 'Hide from summary' })).toBeNull();
    await user.click(within(again).getByRole('button', { name: 'Show in summary again' }));
    await waitFor(() => {
      expect(conditions.queryByRole('button', { name: /Hidden and past/ })).toBeNull();
    });
    expect(conditions.getByRole('button', { name: 'Hay fever, details' })).toBeDefined();
    const [shown] = await medplum.searchResources('Condition', {}, NO_CACHE);
    expect(shown?.meta?.tag?.some((t) => t.code === 'hidden') ?? false).toBe(false);
  });

  it('adds a procedure', async () => {
    const { medplum, user } = await setup();
    const dialog = await openForm(user, 'Add procedure');
    await user.type(within(dialog).getByLabelText(/What was done/), 'Tonsils out');
    await user.type(within(dialog).getByLabelText(/^Date/), '08/14/2021{Enter}');
    await user.type(within(dialog).getByLabelText('Doctor or place (optional)'), 'Dr. Ito');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await within(region('Procedures')).findByText('Aug 14, 2021 · Dr. Ito');
    const [saved] = await medplum.searchResources('Procedure', {}, { cache: 'no-cache' });
    expect(saved?.performedDateTime).toBe('2021-08-14');
  });

  it('shows the blood type in the header and corrects it in place', async () => {
    const { medplum, user } = await setup(async (m, patient) => {
      await m.createResource<Observation>({
        resourceType: 'Observation',
        meta: { source: sourceUri('manual') },
        status: 'final',
        code: { coding: [{ system: 'http://loinc.org', code: '882-1' }] },
        subject: subject(patient),
        issued: '2020-01-01T00:00:00Z',
        valueCodeableConcept: { coding: [{ system: 'http://snomed.info/sct', code: '278148006' }] },
      });
    });
    const sheet = await openForm(user, 'Blood type O−');
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit blood type' });
    expect(within(dialog).getByRole('radio', { name: 'O−' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    await user.click(within(dialog).getByRole('radio', { name: 'AB+' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await screen.findByRole('button', { name: 'Blood type AB+' });
    // Corrected in place: still one blood type record, now in its second version.
    const saved = await medplum.searchResources('Observation', { code: '882-1' }, NO_CACHE);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.valueCodeableConcept?.text).toBe('AB+');
  });

  it('adds a blood type when none is on file, and removes it', async () => {
    const { user } = await setup();
    const dialog = await openForm(user, 'Add blood type');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Choose a blood type.')).toBeDefined();
    await user.click(within(dialog).getByRole('radio', { name: 'A+' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    const sheet = await openForm(user, 'Blood type A+');
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    await screen.findByRole('button', { name: 'Add blood type' });
  });

  it('edits a glasses prescription', async () => {
    const { medplum, patient, user } = await setup();
    let dialog = await openForm(user, 'Add prescription');
    await user.type(within(dialog).getByLabelText(/Date of the prescription/), '11/02/2026{Enter}');
    const [sphere] = within(dialog).getAllByLabelText('Sphere (SPH)');
    if (!sphere) {
      throw new Error('no sphere field');
    }
    await user.type(sphere, '-1.25');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    const vision = within(region('Eye prescription'));
    await user.click(await vision.findByRole('button', { name: 'Glasses prescription, details' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Edit' }),
    );
    dialog = await screen.findByRole('dialog', { name: 'Edit prescription' });
    const [editSphere] = within(dialog).getAllByLabelText('Sphere (SPH)');
    expect(editSphere).toHaveProperty('value', '-1.25');
    await user.type(within(dialog).getByLabelText('Eye doctor (optional)'), 'Dr. Lee');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await vision.findByText(/Dr\. Lee/);
    const byPatient = { patient: `Patient/${patient.id}` };
    expect(await medplum.searchResources('VisionPrescription', byPatient, NO_CACHE)).toHaveLength(
      1,
    );
    expect(await medplum.searchResources('Encounter', byPatient, NO_CACHE)).toHaveLength(1);
  });

  it('saves a glasses prescription and shows each eye', async () => {
    const { user } = await setup();
    const dialog = await openForm(user, 'Add prescription');
    await user.type(within(dialog).getByLabelText(/Date of the prescription/), '11/02/2026{Enter}');
    const [rightSphere] = within(dialog).getAllByLabelText('Sphere (SPH)');
    if (!rightSphere) {
      throw new Error('no sphere field');
    }
    await user.type(rightSphere, '-1.25');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    const vision = within(region('Eye prescription'));
    await vision.findByText('Glasses prescription');
    expect(vision.getByText('Right eye (OD)')).toBeDefined();
    expect(vision.getByText('-1.25')).toBeDefined();
  });

  describe('editing who they are', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    async function editName(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: 'Edit details' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit details' });
      const first = within(dialog).getByRole('textbox', { name: /First name/ });
      await user.clear(first);
      await user.type(first, 'Janet');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Edit details' })).toBeNull();
      });
      return dialog;
    }

    it("changes a member's name here only", async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const { medplum, patient, user } = await setup();
      await editName(user);
      const saved = await medplum.readResource('Patient', patient.id, NO_CACHE);
      expect(saved.name?.[0]?.given).toEqual(['Janet']);
      expect(saved.birthDate).toBe('2018-04-30');
      expect(fetchSpy).not.toHaveBeenCalled();
      await screen.findByText(/Janet Doe/);
    });

    it('updates you in your other households too', async () => {
      const calls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((input: string | URL | Request, init?: RequestInit) => {
          calls.push(`${init?.method ?? 'GET'} ${input as string}`);
          return Promise.resolve(
            new Response(JSON.stringify({ updated: ['Lee'] }), { status: 200 }),
          );
        }),
      );
      const { medplum, patient, user } = await setup();
      vi.spyOn(medplum, 'getProfile').mockReturnValue(patient);
      vi.spyOn(medplum, 'getAccessToken').mockReturnValue('token');
      await user.click(screen.getByRole('button', { name: 'Edit details' }));
      expect(await screen.findByText(/This is you/)).toBeDefined();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      await editName(user);
      expect(calls).toEqual(['POST /api/accounts/me/details-sync']);
    });
  });
});
