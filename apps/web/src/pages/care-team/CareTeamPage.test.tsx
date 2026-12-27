import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle, type MedplumClient } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type { Bundle, Patient, Practitioner, SearchParameter } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { careTeamPractitionerIds, familyCareTeam } from '../../care-team/providers.ts';
import { addToCareTeam } from '../../care-team/save.ts';
import { renderMemberPage } from '../../test-utils.tsx';
import { CareTeamPage } from './CareTeamPage.tsx';

beforeAll(() => {
  for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
    indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
  }
});

async function setup(
  add?: (medplum: MedplumClient, hana: Patient, kenji: Patient) => Promise<unknown>,
) {
  const medplum = new MockClient();
  const make = (given: string) =>
    medplum.createResource<Patient>({
      resourceType: 'Patient',
      name: [{ given: [given], family: 'Sato' }],
    });
  const hana = await make('Hana');
  const kenji = await make('Kenji');
  await add?.(medplum, hana, kenji);
  renderMemberPage(<CareTeamPage />, { medplum, memberId: hana.id });
  await screen.findByRole('heading', { name: 'Care team' });
  return { medplum, hana, kenji, user: userEvent.setup() };
}

const teams = async (medplum: MedplumClient) => medplum.searchResources('CareTeam', {});

const provider = (name: string, address?: string) => ({
  resourceType: 'Practitioner' as const,
  meta: { source: sourceUri('manual') },
  active: true,
  name: [{ text: name, family: name.split(' ').at(-1)?.replace(',', '') ?? name }],
  ...(address ? { address: [{ text: address }] } : {}),
});

describe('CareTeamPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds a provider for the chosen members, with call and directions links', async () => {
    const { medplum, hana, kenji, user } = await setup();
    expect(await screen.findByText('No providers for Hana yet')).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText("Enter the provider's name.")).toBeDefined();

    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Dr. Elena Lin, MD');
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Specialty (optional)' }),
      'Pediatrics',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Clinic or practice (optional)' }),
      'Cedar Grove Clinic',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Address (optional)' }),
      '420 Maple Ave, Suite 210',
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Phone (optional)' }),
      '(415) 555-0192',
    );
    expect(within(dialog).getByRole('checkbox', { name: 'Hana' })).toHaveProperty('checked', true);
    await user.click(within(dialog).getByRole('checkbox', { name: 'Kenji' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Dr. Elena Lin, MD')).toBeDefined();
    expect(screen.getByText('Pediatrics · Cedar Grove Clinic')).toBeDefined();
    expect(screen.getByText('Also sees Kenji')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Call Dr. Elena Lin, MD' }).getAttribute('href')).toBe(
      'tel:4155550192',
    );
    // On a computer, Directions open Google Maps on the web.
    expect(
      screen.getByRole('link', { name: 'Directions to Dr. Elena Lin, MD' }).getAttribute('href'),
    ).toContain('google.com/maps/search');

    const all = await teams(medplum);
    for (const member of [hana, kenji]) {
      expect(careTeamPractitionerIds(familyCareTeam(all, member.id))).toHaveLength(1);
    }
  }, 20_000);

  it('adds a provider the family already sees, and removes one', async () => {
    const { medplum, hana, user } = await setup(async (medplum) => {
      await medplum.createResource<Practitioner>({
        resourceType: 'Practitioner',
        meta: { source: sourceUri('manual') },
        name: [{ text: 'Dr. Priya Patel, OD', family: 'Patel' }],
      });
    });
    await user.click(
      await screen.findByRole('button', { name: 'Add someone your family already sees' }),
    );
    const dialog = await screen.findByRole('dialog');
    const select = within(dialog).getByRole('combobox', { name: 'Provider' });
    const option = within(select).getByRole('option', { name: /Dr\. Priya Patel, OD/ });
    await user.selectOptions(select, option);
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Dr. Priya Patel, OD')).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'More for Dr. Priya Patel, OD' }));
    await user.click(await screen.findByRole('menuitem', { name: "Remove from Hana's care team" }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No providers for Hana yet')).toBeDefined();
    await waitFor(async () => {
      expect(careTeamPractitionerIds(familyCareTeam(await teams(medplum), hana.id))).toEqual([]);
    });
  }, 20_000);

  it('suggests providers named in the member’s records', async () => {
    const { user } = await setup(async (medplum, hana) => {
      const lin = await medplum.createResource<Practitioner>({
        resourceType: 'Practitioner',
        name: [{ given: ['Elena'], family: 'Lin', prefix: ['Dr.'] }],
      });
      await medplum.createResource({
        resourceType: 'Immunization',
        status: 'completed',
        patient: { reference: `Patient/${hana.id ?? ''}` },
        vaccineCode: { text: 'Flu shot' },
        occurrenceDateTime: '2026-10-01',
        performer: [{ actor: { reference: `Practitioner/${lin.id}` } }],
      });
    });
    expect(await screen.findByRole('heading', { name: "From Hana's records" })).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Add to care team' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: "From Hana's records" })).toBeNull();
    });
    expect(screen.getByText('Dr. Elena Lin')).toBeDefined();
  }, 20_000);

  it('edits a provider added from portal records, without putting others on a care team', async () => {
    const { medplum, hana, kenji, user } = await setup(async (m, hana, kenji) => {
      const epic = { source: sourceUri('epic', 'https://portal.example.org/fhir') };
      const osei = await m.createResource<Practitioner>({
        ...provider('Maya Osei, MD', '1 Pier Rd'),
        meta: epic,
      });
      // As before this could be edited: on the family's care team, with no details of its own.
      await addToCareTeam(m, hana, osei, undefined);
      await m.createResource({
        resourceType: 'CareTeam',
        meta: epic,
        status: 'active',
        subject: { reference: `Patient/${kenji.id ?? ''}` },
        participant: [{ member: { reference: `Practitioner/${osei.id}` } }],
      });
    });
    await user.click(await screen.findByRole('button', { name: 'More for Maya Osei, MD' }));
    expect(screen.queryByRole('menuitem', { name: "Remove from your family's list" })).toBeNull();
    await user.click(await screen.findByRole('menuitem', { name: 'Edit details' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit provider' });
    expect(within(dialog).getByText(/the original record isn't changed/)).toBeDefined();
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveProperty('disabled', true);
    expect(within(dialog).getByRole('textbox', { name: 'Address (optional)' })).toHaveProperty(
      'value',
      '1 Pier Rd',
    );
    expect(within(dialog).getByRole('checkbox', { name: 'Kenji' })).toHaveProperty(
      'checked',
      false,
    );
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Phone (optional)' }),
      '(415) 555-0123',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('(415) 555-0123')).toBeDefined();
    expect(screen.getByText('1 Pier Rd')).toBeDefined();
    expect(screen.getByText(/with details from your family/)).toBeDefined();
    const all = await teams(medplum);
    expect(careTeamPractitionerIds(familyCareTeam(all, hana.id))).toHaveLength(1);
    expect(familyCareTeam(all, kenji.id)).toBeUndefined();
  }, 20_000);

  it('explains why a provider someone else sees can’t leave the family’s list', async () => {
    const { user } = await setup(async (m, hana, kenji) => {
      const patel = await m.createResource<Practitioner>(provider('Dr. Priya Patel, OD'));
      await addToCareTeam(m, hana, patel, undefined);
      await addToCareTeam(m, kenji, patel, undefined);
    });
    await user.click(await screen.findByRole('button', { name: 'More for Dr. Priya Patel, OD' }));
    await user.click(
      await screen.findByRole('menuitem', { name: "Remove from your family's list" }),
    );
    expect(await screen.findByText(/Kenji still sees them/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'OK' }));
  }, 20_000);

  it('removes a provider no one else sees from the family’s list, keeping the record', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      const ito = await m.createResource<Practitioner>(provider('Dr. Ken Ito'));
      await addToCareTeam(m, hana, ito, undefined);
    });
    await user.click(await screen.findByRole('button', { name: 'More for Dr. Ken Ito' }));
    await user.click(
      await screen.findByRole('menuitem', { name: "Remove from your family's list" }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: "Remove Dr. Ken Ito from your family's list?",
    });
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No providers for Hana yet')).toBeDefined();
    const [ito] = await medplum.searchResources(
      'Practitioner',
      { name: 'Ito' },
      { cache: 'no-cache' },
    );
    expect(ito?.active).toBe(false);
  }, 20_000);

  it('can also remove the details when taking the last person off', async () => {
    const { medplum, user } = await setup(async (m, hana) => {
      const ito = await m.createResource<Practitioner>(provider('Dr. Ken Ito'));
      await addToCareTeam(m, hana, ito, undefined);
    });
    await user.click(await screen.findByRole('button', { name: 'More for Dr. Ken Ito' }));
    await user.click(await screen.findByRole('menuitem', { name: "Remove from Hana's care team" }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Dr. Ken Ito?' });
    await user.click(
      within(dialog).getByRole('checkbox', { name: /Also remove them from your family's list/ }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No providers for Hana yet')).toBeDefined();
    const [ito] = await medplum.searchResources(
      'Practitioner',
      { name: 'Ito' },
      { cache: 'no-cache' },
    );
    expect(ito?.active).toBe(false);
  }, 20_000);

  it('asks an iPhone which map app to use once, then remembers it', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)',
    );
    const { user } = await setup(async (m, hana) => {
      const ito = await m.createResource<Practitioner>(
        provider('Dr. Ken Ito', '1 Main St, Oakland'),
      );
      await addToCareTeam(m, hana, ito, undefined);
    });
    const directions = await screen.findByRole('button', { name: 'Directions to Dr. Ken Ito' });
    await user.click(directions);
    const chooser = await screen.findByRole('dialog', { name: 'Open directions in…' });
    expect(within(chooser).getAllByRole('link')).toHaveLength(2);
    const google = within(chooser).getByRole('link', { name: 'Google Maps' });
    expect(google.getAttribute('href')).toBe(
      'https://www.google.com/maps/search/?api=1&query=1%20Main%20St%2C%20Oakland',
    );
    // Opening the link itself isn't possible here; stop it and keep the choice.
    google.addEventListener('click', (e) => {
      e.preventDefault();
    });
    await user.click(google);
    expect(localStorage.getItem('boshi.mapApp')).toBe('google');
    const link = await screen.findByRole('link', { name: 'Directions to Dr. Ken Ito' });
    expect(link.getAttribute('href')).toContain('google.com/maps');
    expect(link.getAttribute('target')).toBeNull();
    expect(screen.getByText(/Directions open Google Maps/)).toBeDefined();
  }, 20_000);
});
