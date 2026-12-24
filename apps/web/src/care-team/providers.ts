import { CARE_TEAM_MEMBER_ROLE, ProviderSpecialties, sourceUri } from '@boshi/fhir-model';
import { formatHumanName, type MedplumClient } from '@medplum/core';
import type {
  Address,
  CareTeam,
  HumanName,
  Location,
  Organization,
  Patient,
  Practitioner,
  PractitionerRole,
  Reference,
} from '@medplum/fhirtypes';
import { conceptName } from '../member/records.ts';

/*
 * The family's doctors and clinics (PRD data model, "Providers"; US Core).
 * - A doctor is stored once as a Practitioner, shared by the whole household.
 * - Their PractitionerRole holds the specialty, the clinic (an Organization), the phone number
 *   and the office (a Location with the address).
 * - Each member has one CareTeam made by Boshi (subject = the member, `meta.source` manual) that
 *   lists the doctors they see. Only the CareTeam is about one member, so per-member sharing
 *   (ADR-020) hides who sees whom, while the shared doctor records hold nothing about a member.
 */

/** What a parent types in the Add provider form. */
export interface ProviderInput {
  name: string;
  specialty: string;
  clinic: string;
  address: string;
  phone: string;
}

export const emptyProvider = (): ProviderInput => ({
  name: '',
  specialty: '',
  clinic: '',
  address: '',
  phone: '',
});

/** A doctor with everything known about where they practise, in plain words. */
export interface Provider {
  /** The Practitioner's id. */
  id: string;
  practitioner: Practitioner;
  role?: PractitionerRole | undefined;
  organization?: Organization | undefined;
  location?: Location | undefined;
  name: string;
  specialty?: string | undefined;
  clinic?: string | undefined;
  address?: string | undefined;
  phone?: string | undefined;
  /** Added by the family (so the family may edit it), not from a portal. */
  manual: boolean;
}

export const MANUAL_SOURCE = sourceUri('manual');
const isManual = (resource: { meta?: { source?: string } } | undefined) =>
  resource?.meta?.source === MANUAL_SOURCE;

const PREFIXES = /^(dr|doctor|mr|mrs|ms|mx|prof)\.?$/i;

/**
 * A typed name as a FHIR HumanName: "Dr. Elena Lin, MD" → prefix Dr., given Elena, family Lin,
 * suffix MD. The name exactly as typed is kept in `text`, which is what the app shows.
 */
export function parsePersonName(typed: string): HumanName {
  const text = typed.trim().replace(/\s+/g, ' ');
  const [main = '', ...suffixes] = text.split(',').map((part) => part.trim());
  const words = main.split(' ').filter(Boolean);
  const prefix: string[] = [];
  while (words.length > 1 && PREFIXES.test(words[0] ?? '')) {
    prefix.push(words.shift() ?? '');
  }
  const family = words.pop();
  const name: HumanName = { use: 'official', text };
  if (prefix.length > 0) {
    name.prefix = prefix;
  }
  if (words.length > 0) {
    name.given = words;
  }
  if (family) {
    name.family = family;
  }
  const suffix = suffixes.filter(Boolean);
  if (suffix.length > 0) {
    name.suffix = suffix;
  }
  return name;
}

export function practitionerName(practitioner: Practitioner): string {
  const name = practitioner.name?.[0];
  return (
    name?.text ?? (formatHumanName(name, { prefix: true, suffix: true }) || 'Unnamed provider')
  );
}

/** "420 Maple Ave, Suite 210, San Francisco, CA 94110" */
export function formatAddress(address: Address | undefined): string | undefined {
  if (!address) {
    return undefined;
  }
  if (address.text?.trim()) {
    return address.text.trim();
  }
  const stateZip = [address.state, address.postalCode].filter(Boolean).join(' ');
  const parts = [...(address.line ?? []), address.city, stateZip].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

const phoneOf = (telecom: { system?: string; value?: string }[] | undefined) =>
  telecom?.find((t) => t.system === 'phone' && t.value?.trim())?.value?.trim();

const idOf = (ref: Reference | undefined, type: string) => {
  const [kind, id] = ref?.reference?.split('/') ?? [];
  return kind === type ? id : undefined;
};

export interface ProviderRecords {
  practitioners: Practitioner[];
  roles: PractitionerRole[];
  organizations: Organization[];
  locations: Location[];
}

/** Every doctor in the household, keyed by Practitioner id, with their role, clinic and office. */
export function providerDirectory(records: ProviderRecords): Map<string, Provider> {
  const orgs = new Map(records.organizations.map((o) => [o.id, o]));
  const locations = new Map(records.locations.map((l) => [l.id, l]));
  const directory = new Map<string, Provider>();
  for (const practitioner of records.practitioners) {
    // A provider removed from the household is kept inactive (for history), not listed.
    if (!practitioner.id || practitioner.active === false) {
      continue;
    }
    const roles = records.roles.filter(
      (r) => idOf(r.practitioner, 'Practitioner') === practitioner.id && r.active !== false,
    );
    // Prefer the role the family entered; a portal may add others.
    const role = roles.find(isManual) ?? roles[0];
    const organization = orgs.get(idOf(role?.organization, 'Organization'));
    const location = locations.get(idOf(role?.location?.[0], 'Location'));
    const specialty = role?.specialty?.map(conceptName).find(Boolean);
    directory.set(practitioner.id, {
      id: practitioner.id,
      practitioner,
      role,
      organization,
      location,
      name: practitionerName(practitioner),
      specialty,
      clinic: organization?.name ?? role?.organization?.display,
      address:
        formatAddress(location?.address) ??
        formatAddress(organization?.address?.[0]) ??
        formatAddress(practitioner.address?.[0]),
      phone:
        phoneOf(role?.telecom) ?? phoneOf(practitioner.telecom) ?? phoneOf(organization?.telecom),
      manual: isManual(practitioner),
    });
  }
  return directory;
}

/** Sort providers by name. */
export const byName = (a: Provider, b: Provider) => a.name.localeCompare(b.name);

/** The form's values for a provider, to edit them. */
export function providerToInput(provider: Provider): ProviderInput {
  return {
    name: provider.name,
    specialty: provider.specialty ?? '',
    clinic: provider.clinic ?? '',
    address: provider.address ?? '',
    phone: provider.phone ?? '',
  };
}

/** A plain error for the form, or undefined if it can be saved. */
export function validateProvider(input: ProviderInput): string | undefined {
  if (!input.name.trim()) {
    return "Enter the provider's name.";
  }
  if (input.phone.trim() && !/\d{3}/.test(input.phone)) {
    return 'Check the phone number.';
  }
  return undefined;
}

/** The specialty as a CodeableConcept: a NUCC code when it is one we know, else just the words. */
export function specialtyConcept(typed: string) {
  const text = typed.trim();
  const known = ProviderSpecialties.find((s) => s.label.toLowerCase() === text.toLowerCase());
  return known
    ? {
        coding: [{ system: known.system, code: known.code, display: known.display }],
        text: known.label,
      }
    : { text };
}

// --- Care teams ---

/** The CareTeam Boshi keeps for a member (active or not), if there is one. */
export function familyCareTeam(careTeams: CareTeam[], patientId: string): CareTeam | undefined {
  return careTeams.find(
    (t) =>
      idOf(t.subject, 'Patient') === patientId && isManual(t) && t.status !== 'entered-in-error',
  );
}

/** The Practitioner a participant names, directly or through their PractitionerRole. */
export function participantPractitionerId(
  participant: { member?: Reference | undefined },
  roles: PractitionerRole[],
): string | undefined {
  const direct = idOf(participant.member, 'Practitioner');
  if (direct) {
    return direct;
  }
  const roleId = idOf(participant.member, 'PractitionerRole');
  const role = roles.find((r) => r.id === roleId);
  return idOf(role?.practitioner, 'Practitioner');
}

/** The Practitioner ids on a care team, in order, without repeats. */
export function careTeamPractitionerIds(
  team: CareTeam | undefined,
  roles: PractitionerRole[] = [],
): string[] {
  const ids = (team?.participant ?? []).map((p) => participantPractitionerId(p, roles));
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/** A new, empty CareTeam for a member. */
export function newFamilyCareTeam(patient: Patient, firstName: string): CareTeam {
  return {
    resourceType: 'CareTeam',
    meta: { source: MANUAL_SOURCE },
    status: 'active',
    name: `${firstName}'s care team`,
    subject: {
      reference: `Patient/${patient.id ?? ''}`,
      display: formatHumanName(patient.name?.[0]),
    },
    participant: [],
  };
}

/** The care team with this doctor on it (unchanged if they already are). */
export function withPractitioner(team: CareTeam, practitioner: Practitioner): CareTeam {
  if (careTeamPractitionerIds(team).includes(practitioner.id ?? '')) {
    return team;
  }
  return {
    ...team,
    status: 'active',
    participant: [
      ...(team.participant ?? []),
      {
        role: [{ coding: [CARE_TEAM_MEMBER_ROLE], text: 'Care provider' }],
        member: {
          reference: `Practitioner/${practitioner.id ?? ''}`,
          display: practitionerName(practitioner),
        },
      },
    ],
  };
}

/** The care team without this doctor. An empty team is marked inactive. */
export function withoutPractitioner(
  team: CareTeam,
  practitionerId: string,
  roles: PractitionerRole[] = [],
): CareTeam {
  const participant = (team.participant ?? []).filter(
    (p) => participantPractitionerId(p, roles) !== practitionerId,
  );
  return {
    ...team,
    participant,
    status: participant.length > 0 ? 'active' : 'inactive',
  };
}

/** The members (by id) whose active care teams include this doctor. */
export function membersSeeing(
  practitionerId: string,
  careTeams: CareTeam[],
  roles: PractitionerRole[] = [],
): Set<string> {
  const ids = new Set<string>();
  for (const team of careTeams) {
    const patientId = idOf(team.subject, 'Patient');
    if (
      patientId &&
      team.status === 'active' &&
      careTeamPractitionerIds(team, roles).includes(practitionerId)
    ) {
      ids.add(patientId);
    }
  }
  return ids;
}

/** "Also sees Hana and Kenji" */
export function alsoSeesLabel(names: string[]): string | undefined {
  if (names.length === 0) {
    return undefined;
  }
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
  return `Also sees ${list ?? ''}`;
}

// --- Links ---

/** A `tel:` link for a typed phone number, or undefined if it has no digits. */
export function phoneHref(phone: string | undefined): string | undefined {
  const digits = phone?.replace(/[^\d+]/g, '') ?? '';
  return /\d/.test(digits) ? `tel:${digits}` : undefined;
}

/** A doctor or clinic name to suggest, with the record it points to. */
export interface ProviderName {
  label: string;
  reference: string;
}

/** The household's doctors and clinics, by name, e.g. to say who a document is from. */
export async function loadProviderNames(medplum: MedplumClient): Promise<ProviderName[]> {
  const [practitioners, organizations] = await Promise.all([
    medplum.searchResources('Practitioner', { _count: '500' }),
    medplum.searchResources('Organization', { _count: '500' }),
  ]);
  return [
    ...practitioners
      .filter((p) => p.active !== false)
      .map((p) => ({
        label: practitionerName(p),
        reference: `Practitioner/${p.id}`,
      })),
    ...organizations
      .filter((o) => o.name && o.active !== false)
      .map((o) => ({ label: o.name ?? '', reference: `Organization/${o.id}` })),
  ].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Doctors named in a member's records (e.g. who gave a vaccine, who wrote a document, a portal's
 * care team) who are in the household's list but not yet on the member's care team.
 */
export function providersFromRecords(
  refs: (Reference | undefined)[],
  directory: Map<string, Provider>,
  onTeam: string[],
  roles: PractitionerRole[] = [],
): Provider[] {
  const found = new Map<string, Provider>();
  for (const r of refs) {
    const id = r ? participantPractitionerId({ member: r }, roles) : undefined;
    const provider = id ? directory.get(id) : undefined;
    if (provider && !onTeam.includes(provider.id)) {
      found.set(provider.id, provider);
    }
  }
  return [...found.values()].sort(byName);
}
