import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type { Bundle, Patient, SearchParameter } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { beforeAll, describe, expect, it } from 'vitest';
import { careTeamPractitionerIds, familyCareTeam } from './providers.ts';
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
