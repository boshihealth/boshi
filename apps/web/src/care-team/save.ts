import type { MedplumClient } from '@medplum/core';
import type {
  CareTeam,
  Location,
  Organization,
  Patient,
  Practitioner,
  PractitionerRole,
  Reference,
  Resource,
} from '@medplum/fhirtypes';
import { memberDisplayName } from '../household.ts';
import {
  careTeamPractitionerIds,
  familyCareTeam,
  familyInput,
  isAmong,
  MANUAL_SOURCE,
  newFamilyCareTeam,
  parsePersonName,
  practitionerIds,
  providerDirectory,
  specialtyConcept,
  withoutPractitioner,
  withPractitioner,
  type Provider,
  type ProviderInput,
  type ProviderRecords,
} from './providers.ts';

const COUNT = { _count: '500' };
const fresh = { cache: 'no-cache' as const };

/** Everything the Care team tab needs: the household's doctors and every care team you can see. */
export async function loadCareTeams(medplum: MedplumClient) {
  const [practitioners, roles, organizations, locations, careTeams] = await Promise.all([
    medplum.searchResources('Practitioner', COUNT, fresh),
    medplum.searchResources('PractitionerRole', COUNT, fresh),
    medplum.searchResources('Organization', COUNT, fresh),
    medplum.searchResources('Location', COUNT, fresh),
    medplum.searchResources('CareTeam', COUNT, fresh),
  ]);
  const records: ProviderRecords = { practitioners, roles, organizations, locations };
  return { records, directory: providerDirectory(records), careTeams: [...careTeams] };
}

export type CareTeamData = Awaited<ReturnType<typeof loadCareTeams>>;

const ref = <T extends Resource>(resource: T, display?: string): Reference<T> => ({
  reference: `${resource.resourceType}/${resource.id ?? ''}`,
  ...(display ? { display } : {}),
});

/** The household clinic with this name, or a new one. Clinics are shared, so reuse avoids copies. */
async function findOrCreateClinic(
  medplum: MedplumClient,
  name: string,
  organizations: Organization[],
): Promise<Organization> {
  const existing = organizations.find(
    (o) => o.name?.trim().toLowerCase() === name.toLowerCase() && o.active !== false,
  );
  return (
    existing ??
    medplum.createResource<Organization>({
      resourceType: 'Organization',
      meta: { source: MANUAL_SOURCE },
      active: true,
      name,
    })
  );
}

/**
 * Saves a provider the family entered, as shared household records: the Practitioner, their
 * clinic (Organization), office (Location, holding the address) and PractitionerRole (specialty,
 * clinic, office, phone). Nothing here says which member sees them; that is each member's CareTeam.
 *
 * For a provider from a patient portal, the portal's records are left as they are: only a role and
 * office of the family's own are written, with what differs from the portal's.
 */
export async function saveProvider(
  medplum: MedplumClient,
  input: ProviderInput,
  records: ProviderRecords,
  existing?: Provider,
): Promise<Practitioner> {
  const { name, clinic, address, phone, specialty } = familyInput(input, existing);
  const oldRole = existing?.role?.meta?.source === MANUAL_SOURCE ? existing.role : undefined;
  if (existing && !existing.manual && !oldRole && !(clinic || address || phone || specialty)) {
    return existing.practitioner; // Nothing of the family's own to keep.
  }

  let practitioner: Practitioner;
  if (!existing) {
    practitioner = await medplum.createResource<Practitioner>({
      resourceType: 'Practitioner',
      meta: { source: MANUAL_SOURCE },
      active: true,
      name: [parsePersonName(name)],
    });
  } else if (existing.manual) {
    practitioner = await medplum.updateResource<Practitioner>({
      ...existing.practitioner,
      name: [parsePersonName(name), ...(existing.practitioner.name ?? []).slice(1)],
    });
  } else {
    practitioner = existing.practitioner;
  }

  const organization = clinic
    ? existing?.organization?.name?.trim().toLowerCase() === clinic.toLowerCase()
      ? existing.organization
      : await findOrCreateClinic(medplum, clinic, records.organizations)
    : undefined;

  // The office belongs to this role only, so it is safe to change in place.
  const oldLocation =
    existing?.location?.meta?.source === MANUAL_SOURCE ? existing.location : undefined;
  let location: Location | undefined;
  if (address) {
    const office: Location = {
      ...(oldLocation ?? { resourceType: 'Location', meta: { source: MANUAL_SOURCE } }),
      resourceType: 'Location',
      status: 'active',
      name: clinic || `${name}'s office`,
      address: { text: address },
    };
    if (organization) {
      office.managingOrganization = ref(organization, organization.name);
    } else {
      delete office.managingOrganization;
    }
    location = oldLocation
      ? await medplum.updateResource(office)
      : await medplum.createResource(office);
  } else if (oldLocation?.id) {
    await medplum.deleteResource('Location', oldLocation.id).catch(() => undefined);
  }

  const role: PractitionerRole = {
    ...(oldRole ?? { resourceType: 'PractitionerRole', meta: { source: MANUAL_SOURCE } }),
    resourceType: 'PractitionerRole',
    active: true,
    practitioner: ref(practitioner, name),
  };
  // Clear what was left empty, then set what was typed.
  delete role.organization;
  delete role.location;
  delete role.specialty;
  delete role.telecom;
  if (organization) {
    role.organization = ref(organization, organization.name);
  }
  if (location) {
    role.location = [ref(location, location.name)];
  }
  if (specialty) {
    role.specialty = [specialtyConcept(specialty)];
  }
  if (phone) {
    role.telecom = [{ system: 'phone', value: phone, use: 'work' }];
  }
  if (role.id) {
    await medplum.updateResource(role);
  } else {
    await medplum.createResource(role);
  }
  return practitioner;
}

/**
 * Puts a doctor on exactly the chosen members' care teams, among the members you can see:
 * added where chosen, removed where not. Creates a member's care team the first time.
 */
export async function setProviderMembers(
  medplum: MedplumClient,
  practitioner: Practitioner,
  chosenIds: string[],
  members: Patient[],
  careTeams: CareTeam[],
  /** All the doctor's records, when there are several. */
  ids: readonly string[] = [practitioner.id ?? ''],
): Promise<void> {
  for (const member of members) {
    if (!member.id) {
      continue;
    }
    const team = familyCareTeam(careTeams, member.id);
    const has = careTeamPractitionerIds(team).some((id) => ids.includes(id));
    const wants = chosenIds.includes(member.id);
    if (wants && !has) {
      await addToCareTeam(medplum, member, practitioner, team);
    } else if (!wants && has && team) {
      await medplum.updateResource(withoutPractitioner(team, ids));
    }
  }
}

/** Adds a doctor to one member's care team, creating the team if needed. */
export async function addToCareTeam(
  medplum: MedplumClient,
  member: Patient,
  practitioner: Practitioner,
  team: CareTeam | undefined,
): Promise<CareTeam> {
  if (team) {
    return medplum.updateResource(withPractitioner(team, practitioner));
  }
  const firstName = member.name?.[0]?.given?.[0] ?? memberDisplayName(member);
  return medplum.createResource(
    withPractitioner(newFamilyCareTeam(member, firstName), practitioner),
  );
}

/** Takes a doctor off one member's care team. The doctor stays in the household's list. */
export async function removeFromCareTeam(
  medplum: MedplumClient,
  team: CareTeam,
  provider: Provider,
): Promise<CareTeam> {
  return medplum.updateResource(withoutPractitioner(team, practitionerIds(provider)));
}

/**
 * Removes a provider the family entered from the household's list. Allowed only when no member
 * still sees them (the page checks); any team still listing them is cleared first. Nothing is
 * deleted: the Practitioner and their PractitionerRole are marked inactive, so appointments and
 * documents that name them keep making sense and the change stays in their history.
 */
export async function removeFromHousehold(
  medplum: MedplumClient,
  provider: Provider,
  careTeams: CareTeam[],
  roles: PractitionerRole[] = [],
): Promise<void> {
  for (const team of careTeams) {
    if (
      team.meta?.source === MANUAL_SOURCE &&
      isAmong(provider, careTeamPractitionerIds(team, roles))
    ) {
      await medplum.updateResource(withoutPractitioner(team, practitionerIds(provider), roles));
    }
  }
  const familyRoles = roles.filter(
    (r) =>
      r.practitioner?.reference === `Practitioner/${provider.id}` &&
      r.meta?.source === MANUAL_SOURCE &&
      r.active !== false,
  );
  for (const role of familyRoles) {
    await medplum.updateResource<PractitionerRole>({ ...role, active: false });
  }
  await medplum.updateResource<Practitioner>({ ...provider.practitioner, active: false });
}
