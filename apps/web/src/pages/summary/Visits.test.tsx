import { CARE_TEAM_MEMBER_ROLE, sourceUri } from '@boshi/fhir-model';
import { noteText } from '@boshi/forms';
import { indexSearchParameterBundle, type MedplumClient } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type {
  Bundle,
  CareTeam,
  DocumentReference,
  Encounter,
  Patient,
  Practitioner,
  SearchParameter,
} from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { renderMemberPage } from '../../test-utils.tsx';
import { SummaryPage } from './SummaryPage.tsx';

const NO_CACHE = { cache: 'no-cache' as const };
const MANUAL = sourceUri('manual');
const VISIT_TYPES = 'https://boshihealth.com/fhir/CodeSystem/visit-type';

async function setup(add?: (medplum: MedplumClient, patient: Patient) => Promise<unknown>) {
  const medplum = new MockClient();
  const patient = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
    birthDate: '2018-04-30',
  });
  await add?.(medplum, patient);
  renderMemberPage(<SummaryPage />, { medplum, memberId: patient.id });
  await screen.findByRole('region', { name: 'Visits' });
  return { medplum, patient, user: userEvent.setup() };
}

const visits = () => within(screen.getByRole('region', { name: 'Visits' }));

/** Opens Add visit and picks the kind of visit. */
async function openForm(
  user: ReturnType<typeof userEvent.setup>,
  type: 'Medical' | 'Dental' | 'Therapy',
) {
  await user.click(visits().getByRole('button', { name: 'Add visit' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add visit' });
  await user.click(within(dialog).getByRole('radio', { name: type }));
  return dialog;
}

async function closed() {
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });
}

const byPatient = (patient: Patient) => ({ patient: `Patient/${patient.id ?? ''}` });

describe('Visits on the Summary', () => {
  beforeAll(() => {
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });

  it('starts empty, with one button for every kind of visit', async () => {
    await setup();
    expect(visits().getByText(/No visits yet/)).toBeDefined();
    expect(visits().getAllByRole('button', { name: /visit/i })).toHaveLength(1);
    expect(visits().getByRole('button', { name: 'Add visit' })).toBeDefined();
  });

  it('shows visits from a portal, which can be hidden but not edited, and no eye exams', async () => {
    const { user } = await setup(async (medplum, patient) => {
      const subject = { reference: `Patient/${patient.id ?? ''}` };
      const visit = await medplum.createResource<Encounter>({
        resourceType: 'Encounter',
        meta: { source: sourceUri('epic', 'https://portal.test/R4') },
        status: 'finished',
        class: { code: '13', display: 'Support' },
        type: [
          { coding: [{ system: 'urn:oid:1.2.3', code: '1004', display: 'Elective' }] },
          { text: 'Office Visit' },
        ],
        subject,
        period: { start: '2025-03-04T15:00:00Z' },
        participant: [{ individual: { display: 'Dr. Example' } }],
      });
      await medplum.createResource({
        resourceType: 'Procedure',
        meta: { source: sourceUri('epic', 'https://portal.test/R4') },
        status: 'completed',
        code: { text: 'Ear tubes' },
        subject,
        encounter: { reference: `Encounter/${visit.id}` },
      });
      await medplum.createResource<Encounter>({
        resourceType: 'Encounter',
        meta: { source: MANUAL },
        status: 'finished',
        class: { code: 'AMB' },
        type: [{ text: 'Eye exam' }],
        subject,
      });
    });
    expect(await visits().findByText('Office Visit')).toBeDefined();
    expect(visits().getByText('Mar 4, 2025 · Dr. Example · Ear tubes')).toBeDefined();
    expect(visits().queryByText('Eye exam')).toBeNull();
    const procedures = within(screen.getByRole('region', { name: /Procedures/ }));
    expect(procedures.getByText('Ear tubes')).toBeDefined();

    await user.click(visits().getByText('Office Visit'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Hide/ })).toBeDefined();
    expect(within(dialog).queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it('adds a doctor visit by default, with its reason', async () => {
    const { medplum, patient, user } = await setup();
    await user.click(visits().getByRole('button', { name: 'Add visit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add visit' });
    expect(within(dialog).getByRole('radio', { name: 'Medical' })).toHaveProperty('checked', true);
    // Only a doctor visit asks for a reason; only a dental one for what was done.
    expect(within(dialog).queryByRole('checkbox', { name: 'Cleaning' })).toBeNull();
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '11/03/2026{Enter}');
    await user.type(within(dialog).getByLabelText('Doctor or clinic (optional)'), 'Dr. Lin');
    await user.type(within(dialog).getByLabelText('Reason for the visit (optional)'), 'Ear ache');
    await user.type(within(dialog).getByLabelText('Notes (optional)'), 'Drops for a week.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();

    await visits().findByText('Doctor visit');
    expect(visits().getByText('Nov 3, 2026 · Dr. Lin · Ear ache')).toBeDefined();
    const [encounter] = await medplum.searchResources('Encounter', byPatient(patient), NO_CACHE);
    expect(encounter).toMatchObject({
      status: 'finished',
      type: [{ coding: [{ system: VISIT_TYPES, code: 'medical-visit' }] }],
      reasonCode: [{ text: 'Ear ache' }],
      participant: [{ individual: { display: 'Dr. Lin' } }],
    });
    const [note] = await medplum.searchResources('DocumentReference', byPatient(patient), NO_CACHE);
    expect(note?.type?.coding?.[0]?.code).toBe('11506-3');
    expect(noteText(note)).toBe('Drops for a week.');

    // Editing keeps it a doctor visit: the kind can no longer be changed.
    await user.click(visits().getByRole('button', { name: 'Doctor visit, details' }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }));
    const edit = await screen.findByRole('dialog', { name: 'Edit doctor visit' });
    expect(within(edit).queryByRole('radio', { name: 'Dental' })).toBeNull();
    expect(within(edit).getByLabelText('Reason for the visit (optional)')).toHaveProperty(
      'value',
      'Ear ache',
    );
  });

  it('shows the fields for the kind picked, keeping what was typed', async () => {
    const { user } = await setup();
    const dialog = await openForm(user, 'Dental');
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '11/03/2026{Enter}');
    await user.type(within(dialog).getByLabelText('Dentist or clinic (optional)'), 'Dr. Sato');
    expect(within(dialog).getByRole('checkbox', { name: 'Cleaning' })).toBeDefined();
    expect(within(dialog).queryByLabelText('Reason for the visit (optional)')).toBeNull();

    await user.click(within(dialog).getByRole('radio', { name: 'Therapy' }));
    expect(within(dialog).queryByRole('checkbox', { name: 'Cleaning' })).toBeNull();
    expect(within(dialog).getByRole('radio', { name: 'Psychiatrist' })).toBeDefined();
    expect(within(dialog).getByLabelText('Therapist or clinic (optional)')).toHaveProperty(
      'value',
      'Dr. Sato',
    );
    expect(within(dialog).getByText(/Private: shown only when you open this visit/)).toBeDefined();
  });

  it('logs a dental visit, adding a typed dentist to the care team', async () => {
    const { medplum, patient, user } = await setup();
    const dialog = await openForm(user, 'Dental');
    // Only the date is required.
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Add the date of the visit.')).toBeDefined();

    await user.type(within(dialog).getByLabelText(/Date of the visit/), '11/03/2026{Enter}');
    await user.type(within(dialog).getByLabelText('Dentist or clinic (optional)'), 'Dr. Mira Sato');
    await user.click(
      await within(dialog).findByRole('checkbox', {
        name: "Add Dr. Mira Sato to Jane's care team",
      }),
    );
    await user.click(within(dialog).getByRole('checkbox', { name: 'Cleaning' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'X-rays' }));
    await user.type(within(dialog).getByLabelText('Notes (optional)'), 'No cavities.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();

    await visits().findByText('Dental visit');
    expect(visits().getByText('Nov 3, 2026 · Dr. Mira Sato · Cleaning, X-rays')).toBeDefined();
    // What was done is listed with the visit, not as procedures of its own.
    expect(
      within(screen.getByRole('region', { name: 'Procedures' })).getByText(/No surgeries/),
    ).toBeDefined();

    const [practitioner] = await medplum.searchResources(
      'Practitioner',
      { name: 'Sato' },
      NO_CACHE,
    );
    expect(practitioner?.name?.[0]?.text).toBe('Dr. Mira Sato');
    const teams = await medplum.searchResources('CareTeam', {}, NO_CACHE);
    expect(teams[0]?.participant?.[0]?.member?.reference).toBe(
      `Practitioner/${practitioner?.id ?? ''}`,
    );
    const [role] = await medplum.searchResources('PractitionerRole', {}, NO_CACHE);
    expect(role?.specialty?.[0]?.text).toBe('Dentist');

    const [encounter] = await medplum.searchResources('Encounter', byPatient(patient), NO_CACHE);
    expect(encounter).toMatchObject({
      status: 'finished',
      meta: { source: MANUAL },
      period: { start: '2026-11-03' },
      participant: [
        {
          individual: {
            reference: `Practitioner/${practitioner?.id ?? ''}`,
            display: 'Dr. Mira Sato',
          },
        },
      ],
    });
    const procedures = await medplum.searchResources(
      'Procedure',
      { encounter: `Encounter/${encounter?.id ?? ''}` },
      NO_CACHE,
    );
    expect(procedures.map((p) => p.code?.text).sort()).toEqual(['Cleaning', 'X-rays']);
    const [note] = await medplum.searchResources('DocumentReference', byPatient(patient), NO_CACHE);
    expect(note?.type?.coding?.[0]?.code).toBe('28618-7');
    expect(noteText(note)).toBe('No cavities.');
    const provenance = await medplum.searchResources(
      'Provenance',
      { target: `Encounter/${encounter?.id ?? ''}` },
      NO_CACHE,
    );
    expect(provenance).toHaveLength(1);
  });

  it('edits a dental visit in place, keeping its history', async () => {
    const { medplum, patient, user } = await setup();
    let dialog = await openForm(user, 'Dental');
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '11/03/2026{Enter}');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Cleaning' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();

    await user.click(await visits().findByRole('button', { name: 'Dental visit, details' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('Cleaning')).toBeDefined();
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }));
    dialog = await screen.findByRole('dialog', { name: 'Edit dental visit' });
    expect(within(dialog).getByRole('checkbox', { name: 'Cleaning' })).toHaveProperty(
      'checked',
      true,
    );
    await user.click(within(dialog).getByRole('checkbox', { name: 'Cleaning' }));
    await user.type(within(dialog).getByLabelText('Anything else done (optional)'), 'Filling');
    await user.type(within(dialog).getByLabelText('Dentist or clinic (optional)'), 'Bright Smiles');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await visits().findByText('Nov 3, 2026 · Bright Smiles · Filling');

    const encounters = await medplum.searchResources('Encounter', byPatient(patient), NO_CACHE);
    expect(encounters).toHaveLength(1);
    const history = await medplum.readHistory('Encounter', encounters[0]?.id ?? '');
    expect(history.entry?.length).toBe(2);
    const procedures = await medplum.searchResources('Procedure', byPatient(patient), NO_CACHE);
    expect(procedures.map((p) => [p.code?.text, p.status]).sort()).toEqual([
      ['Cleaning', 'entered-in-error'],
      ['Filling', 'completed'],
    ]);
    // No provider was added: the box was left unticked.
    expect(
      await medplum.searchResources('Practitioner', { name: 'Bright' }, NO_CACHE),
    ).toHaveLength(0);
    const responses = await medplum.searchResources(
      'QuestionnaireResponse',
      { subject: `Patient/${patient.id}` },
      NO_CACHE,
    );
    expect(responses).toHaveLength(1);
  });

  it('removes a visit after asking, with its procedures and notes', async () => {
    const { medplum, patient, user } = await setup();
    const dialog = await openForm(user, 'Dental');
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '11/03/2026{Enter}');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Fluoride' }));
    await user.type(within(dialog).getByLabelText('Notes (optional)'), 'All good.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();

    await user.click(await visits().findByRole('button', { name: 'Dental visit, details' }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    expect(within(sheet).getByText('Remove Dental visit?')).toBeDefined();
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    await visits().findByText(/No visits yet/);

    const [encounter] = await medplum.searchResources('Encounter', byPatient(patient), NO_CACHE);
    expect(encounter?.status).toBe('entered-in-error');
    const [procedure] = await medplum.searchResources('Procedure', byPatient(patient), NO_CACHE);
    expect(procedure?.status).toBe('entered-in-error');
    const [note] = await medplum.searchResources('DocumentReference', byPatient(patient), NO_CACHE);
    expect(note?.status).toBe('entered-in-error');
    const [response] = await medplum.searchResources(
      'QuestionnaireResponse',
      { subject: `Patient/${patient.id}` },
      NO_CACHE,
    );
    expect(response?.status).toBe('entered-in-error');
  });

  it('keeps therapy notes out of the list, showing them only in the details', async () => {
    const { medplum, patient, user } = await setup();
    const dialog = await openForm(user, 'Therapy');
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '12/01/2026{Enter}');
    await user.click(within(dialog).getByRole('radio', { name: 'Psychiatrist' }));
    await user.type(within(dialog).getByLabelText(/^Notes/), 'Private words about sleep.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();

    const row = await visits().findByRole('button', { name: 'Psychiatry visit, details' });
    expect(within(row).getByText('Dec 1, 2026')).toBeDefined();
    expect(screen.queryByText(/Private words/)).toBeNull();
    await user.click(row);
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('Private words about sleep.')).toBeDefined();

    const [note] = await medplum.searchResources('DocumentReference', byPatient(patient), NO_CACHE);
    expect(note?.type?.coding?.[0]?.code).toBe('28628-6');
    const [encounter] = await medplum.searchResources('Encounter', byPatient(patient), NO_CACHE);
    expect(encounter?.type?.[0]?.coding?.[0]).toMatchObject({
      system: VISIT_TYPES,
      code: 'psychiatry-visit',
    });
  });

  it('saves a therapy visit with only a date: optional fields never block', async () => {
    const { medplum, patient, user } = await setup();
    const dialog = await openForm(user, 'Therapy');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Add the date of the visit.')).toBeDefined();
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '12/01/2026{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await visits().findByText('Therapy visit');
    expect(
      await medplum.searchResources('DocumentReference', byPatient(patient), NO_CACHE),
    ).toHaveLength(0);
  });

  it("points to a provider on the member's care team when picked", async () => {
    let practitioner: Practitioner | undefined;
    const { medplum, patient, user } = await setup(async (m, p) => {
      practitioner = await m.createResource<Practitioner>({
        resourceType: 'Practitioner',
        meta: { source: MANUAL },
        active: true,
        name: [{ text: 'Dr. Ana Ruiz', given: ['Ana'], family: 'Ruiz' }],
      });
      await m.createResource<CareTeam>({
        resourceType: 'CareTeam',
        meta: { source: MANUAL },
        status: 'active',
        subject: { reference: `Patient/${p.id ?? ''}` },
        participant: [
          {
            role: [{ coding: [CARE_TEAM_MEMBER_ROLE] }],
            member: { reference: `Practitioner/${practitioner.id ?? ''}`, display: 'Dr. Ana Ruiz' },
          },
        ],
      });
    });
    const dialog = await openForm(user, 'Therapy');
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '12/01/2026{Enter}');
    const field = within(dialog).getByLabelText('Therapist or clinic (optional)');
    // The care team is offered as choices; typing a provider's name picks them too.
    await user.type(field, 'Dr. Ana');
    await within(dialog).findByRole('checkbox', { name: "Add Dr. Ana to Jane's care team" });
    expect(screen.getByRole('option', { name: 'Dr. Ana Ruiz', hidden: true })).toBeDefined();
    await user.type(field, ' Ruiz');
    // Already on the care team: nothing to add.
    expect(within(dialog).queryByRole('checkbox', { name: /care team/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await visits().findByText('Dec 1, 2026 · Dr. Ana Ruiz');
    const [encounter] = await medplum.searchResources('Encounter', byPatient(patient), NO_CACHE);
    expect(encounter?.participant?.[0]?.individual).toEqual({
      reference: `Practitioner/${practitioner?.id ?? ''}`,
      display: 'Dr. Ana Ruiz',
    });
    expect(await medplum.searchResources('Practitioner', { name: 'Ruiz' }, NO_CACHE)).toHaveLength(
      1,
    );
  });

  it('lets the family hide, but not edit, a visit from elsewhere', async () => {
    const { medplum, patient, user } = await setup(async (m, p) => {
      await m.createResource<Encounter>({
        resourceType: 'Encounter',
        meta: { source: sourceUri('epic', 'https://fhir.example.org/R4') },
        status: 'finished',
        class: { code: 'AMB' },
        type: [{ coding: [{ system: VISIT_TYPES, code: 'dental-visit' }] }],
        subject: { reference: `Patient/${p.id ?? ''}` },
        period: { start: '2026-06-01' },
      });
    });
    await user.click(await visits().findByRole('button', { name: 'Dental visit, details' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).queryByRole('button', { name: 'Edit' })).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Hide from summary' }));
    await user.click(within(sheet).getByRole('button', { name: 'Hide' }));
    await visits().findByRole('button', { name: 'Hidden and past (1)' });
    const [saved] = await medplum.searchResources('Encounter', byPatient(patient), NO_CACHE);
    expect(saved?.meta?.tag?.some((t) => t.code === 'hidden')).toBe(true);
    expect(saved?.status).toBe('finished');
  });

  it('keeps visit notes off the Documents list', async () => {
    const { isListedDocument } = await import('../../member/documents.ts');
    const note: DocumentReference = {
      resourceType: 'DocumentReference',
      meta: { source: MANUAL },
      status: 'current',
      type: { coding: [{ system: 'http://loinc.org', code: '34792-2' }] },
      content: [{ attachment: { contentType: 'text/plain', data: 'aGk=' } }],
      context: { encounter: [{ reference: 'Encounter/1' }] },
    };
    expect(isListedDocument(note)).toBe(false);
    expect(isListedDocument({ ...note, context: {} })).toBe(true);
  });
});
