import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type {
  Bundle,
  Location,
  Organization,
  Patient,
  Practitioner,
  PractitionerRole,
  SearchParameter,
} from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  careTeamPractitionerIds,
  familyCareTeam,
  hasFamilyDetails,
  providerToInput,
} from './providers.ts';
import { loadCareTeams, removeFromHousehold, saveProvider, setProviderMembers } from './save.ts';

beforeAll(() => {
  for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
    indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
  }
});

async function family() {
  const medplum = new MockClient();
  const make = (given: string) =>
    medplum.createResource<Patient>({
      resourceType: 'Patient',
      name: [{ given: [given], family: 'Sato' }],
    });
  return { medplum, hana: await make('Hana'), kenji: await make('Kenji') };
}

const input = {
  name: 'Dr. Elena Lin, MD',
  specialty: 'Pediatrics',
  clinic: 'Cedar Grove Clinic',
  address: '420 Maple Ave, Suite 210, San Francisco',
  phone: '(415) 555-0192',
};

describe('saveProvider and setProviderMembers', () => {
  it('stores a doctor once and puts them on each chosen member’s care team', async () => {
    const { medplum, hana, kenji } = await family();
    let data = await loadCareTeams(medplum);
    const practitioner = await saveProvider(medplum, input, data.records);
    await setProviderMembers(
      medplum,
      practitioner,
      [hana.id, kenji.id],
      [hana, kenji],
      data.careTeams,
    );

    data = await loadCareTeams(medplum);
    const provider = data.directory.get(practitioner.id ?? '');
    expect(provider).toMatchObject({
      name: 'Dr. Elena Lin, MD',
      specialty: 'Pediatrics',
      clinic: 'Cedar Grove Clinic',
      address: '420 Maple Ave, Suite 210, San Francisco',
      phone: '(415) 555-0192',
      manual: true,
    });
    expect(provider?.role?.meta?.source).toBe(sourceUri('manual'));
    expect(provider?.practitioner.name?.[0]?.family).toBe('Lin');
    // Nothing about a member on the shared records.
    expect(JSON.stringify(provider?.role)).not.toContain('Patient/');

    for (const member of [hana, kenji]) {
      const team = familyCareTeam(data.careTeams, member.id);
      expect(team?.subject?.reference).toBe(`Patient/${member.id}`);
      expect(careTeamPractitionerIds(team)).toEqual([practitioner.id]);
    }

    // Unchoosing Kenji takes the doctor off his team only.
    await setProviderMembers(medplum, practitioner, [hana.id], [hana, kenji], data.careTeams);
    data = await loadCareTeams(medplum);
    expect(careTeamPractitionerIds(familyCareTeam(data.careTeams, hana.id))).toEqual([
      practitioner.id,
    ]);
    const kenjiTeam = familyCareTeam(data.careTeams, kenji.id);
    expect(careTeamPractitionerIds(kenjiTeam)).toEqual([]);
    expect(kenjiTeam?.status).toBe('inactive');
  });

  it('reuses a clinic by name and updates details in place', async () => {
    const { medplum } = await family();
    let data = await loadCareTeams(medplum);
    const lin = await saveProvider(medplum, input, data.records);
    data = await loadCareTeams(medplum);
    await saveProvider(
      medplum,
      { ...input, name: 'Dr. Ken Ito', clinic: 'cedar grove clinic ', address: '', phone: '' },
      data.records,
    );
    data = await loadCareTeams(medplum);
    expect(data.records.organizations.filter((o) => o.name === 'Cedar Grove Clinic')).toHaveLength(
      1,
    );

    const existing = data.directory.get(lin.id ?? '');
    await saveProvider(
      medplum,
      { ...input, specialty: 'Family medicine', clinic: '', address: '', phone: '415 555 0100' },
      data.records,
      existing,
    );
    data = await loadCareTeams(medplum);
    expect(data.directory.get(lin.id ?? '')).toMatchObject({
      specialty: 'Family medicine',
      clinic: undefined,
      address: undefined,
      phone: '415 555 0100',
    });
    expect(
      data.records.roles.filter(
        (r) => r.practitioner?.reference === `Practitioner/${lin.id ?? ''}`,
      ),
    ).toHaveLength(1);
  });
});

describe('saveProvider for a doctor from a patient portal', () => {
  const epic = { source: sourceUri('epic', 'https://portal.example.org/fhir') };

  async function portalDoctor() {
    const { medplum } = await family();
    const doctor = await medplum.createResource<Practitioner>({
      resourceType: 'Practitioner',
      meta: epic,
      active: true,
      name: [{ text: 'Maya Osei, MD', family: 'Osei' }],
    });
    const clinic = await medplum.createResource<Organization>({
      resourceType: 'Organization',
      meta: epic,
      name: 'Harbor Health',
    });
    const office = await medplum.createResource<Location>({
      resourceType: 'Location',
      meta: epic,
      address: { text: '1 Pier Rd' },
    });
    const role = await medplum.createResource<PractitionerRole>({
      resourceType: 'PractitionerRole',
      meta: epic,
      practitioner: { reference: `Practitioner/${doctor.id}` },
      organization: { reference: `Organization/${clinic.id}` },
      location: [{ reference: `Location/${office.id}` }],
      specialty: [{ text: 'Cardiology' }],
    });
    const load = async () => {
      const data = await loadCareTeams(medplum);
      const provider = data.directory.get(doctor.id);
      if (!provider) {
        throw new Error('provider not listed');
      }
      return { ...data, provider };
    };
    /** Saves the form with some fields changed. */
    const edit = async (changes: Partial<typeof input>) => {
      const { records, provider } = await load();
      await saveProvider(medplum, { ...providerToInput(provider), ...changes }, records, provider);
      return load();
    };
    const familyRoles = async () =>
      (await load()).records.roles.filter((r) => r.meta?.source === sourceUri('manual'));
    return { medplum, doctor, clinic, office, role, load, edit, familyRoles };
  }

  it('keeps only the family’s own details, and leaves the portal’s records alone', async () => {
    const { medplum, doctor, clinic, office, role, edit, familyRoles } = await portalDoctor();
    const { provider } = await edit({ phone: '(415) 555-0123', name: 'Someone Else' });
    expect(provider).toMatchObject({
      name: 'Maya Osei, MD',
      specialty: 'Cardiology',
      clinic: 'Harbor Health',
      address: '1 Pier Rd',
      phone: '(415) 555-0123',
      manual: false,
    });
    expect(hasFamilyDetails(provider)).toBe(true);

    const [own, ...more] = await familyRoles();
    expect(more).toEqual([]);
    expect(own?.practitioner?.reference).toBe(`Practitioner/${doctor.id}`);
    expect(own).not.toHaveProperty('specialty');
    expect(own).not.toHaveProperty('organization');
    expect(own).not.toHaveProperty('location');

    await edit({ address: '9 Hill St', clinic: 'Hill Clinic' });
    expect(await familyRoles()).toHaveLength(1);
    for (const before of [doctor, clinic, office, role]) {
      const now = await medplum.readResource(before.resourceType, before.id, {
        cache: 'no-cache',
      });
      expect(now).toEqual(before);
    }
  });

  it('keeps what the family typed when the portal changes, and shows the portal’s other news', async () => {
    const { medplum, doctor, office, role, edit, load } = await portalDoctor();
    await edit({ address: '9 Hill St' });
    await medplum.updateResource({ ...office, address: { text: '2 Pier Rd' } });
    await medplum.updateResource({
      ...role,
      specialty: [{ text: 'Heart surgery' }],
      telecom: [{ system: 'phone', value: '415-555-0177' }],
    });
    expect((await load()).provider).toMatchObject({
      address: '9 Hill St',
      specialty: 'Heart surgery',
      phone: '415-555-0177',
    });
    // Marked inactive by the portal: the family's details still show.
    await medplum.updateResource({ ...doctor, active: false });
    expect((await load()).provider.address).toBe('9 Hill St');
  });

  it('keeps a family value the portal later agrees with, through another edit', async () => {
    const { medplum, office, edit, load } = await portalDoctor();
    await edit({ address: '9 Hill St' });
    await medplum.updateResource({ ...office, address: { text: '9 Hill St' } });
    await edit({ phone: '415 555 0100' });
    await medplum.updateResource({ ...office, address: { text: '3 Pier Rd' } });
    expect((await load()).provider.address).toBe('9 Hill St');
  });

  it('goes back to the portal’s value when a field is cleared, and saves nothing for no change', async () => {
    const { edit, familyRoles } = await portalDoctor();
    await edit({});
    expect(await familyRoles()).toEqual([]);
    await edit({ address: '9 Hill St', specialty: 'Heart doctor' });
    const { provider } = await edit({ address: '', specialty: '' });
    expect(provider).toMatchObject({ address: '1 Pier Rd', specialty: 'Cardiology' });
    expect(hasFamilyDetails(provider)).toBe(false);
  });
});

describe('removeFromHousehold', () => {
  it('takes a provider off every team and out of the list, keeping the records inactive', async () => {
    const { medplum, hana } = await family();
    let data = await loadCareTeams(medplum);
    const lin = await saveProvider(medplum, input, data.records);
    await setProviderMembers(medplum, lin, [hana.id], [hana], data.careTeams);
    data = await loadCareTeams(medplum);
    const provider = data.directory.get(lin.id ?? '');
    if (!provider) {
      throw new Error('provider not saved');
    }

    await removeFromHousehold(medplum, provider, data.careTeams, data.records.roles);
    data = await loadCareTeams(medplum);
    expect(data.directory.has(lin.id ?? '')).toBe(false);
    expect(careTeamPractitionerIds(familyCareTeam(data.careTeams, hana.id))).toEqual([]);
    // Kept, not deleted, so history and references stay.
    const kept = await medplum.readResource('Practitioner', lin.id ?? '');
    expect(kept.active).toBe(false);
    expect(data.records.roles.every((r) => r.active === false)).toBe(true);
  });
});
