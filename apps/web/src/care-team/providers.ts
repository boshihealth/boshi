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
import { onePerPerson } from './same-provider.ts';

/*
 * The family's doctors and clinics (PRD data model, "Providers"; US Core).
 * - A doctor is stored once as a Practitioner, shared by the whole household.
 * - Their PractitionerRole holds the specialty, the clinic (an Organization), the phone number
 *   and the office (a Location with the address).
 * - Each member has one CareTeam made by Boshi (subject = the member, `meta.source` manual) that
 *   lists the doctors they see. Only the CareTeam is about one member, so per-member sharing
 *   (ADR-020) hides who sees whom, while the shared doctor records hold nothing about a member.
 * - A doctor from a patient portal keeps the portal's records as they are. What the family adds or
 *   corrects goes in a PractitionerRole (and office) of the family's own, pointing to the portal's
 *   Practitioner. It holds only what differs, and is shown first; the portal fills in the rest.
 *   A sync finds records by the portal's ids, which the family's never have, so it can't touch them.
 * - One person can have several Practitioner records, even in one portal. They are shown as one
 *   provider, worked out each time and not saved (see same-provider.ts).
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
  /** Other Practitioner records of the same person. */
  otherIds: string[];
  practitioner: Practitioner;
  role?: PractitionerRole | undefined;
  organization?: Organization | undefined;
  location?: Location | undefined;
  name: string;
  specialty?: string | undefined;
  clinic?: string | undefined;
  address?: string | undefined;
  phone?: string | undefined;
  /** Added by the family, not from a portal. */
  manual: boolean;
  /** For a doctor from a portal: what the family entered, and what the portal says. */
  overlay?: { family: ProviderDetails; portal: ProviderDetails } | undefined;
}

/** What can be known about where a doctor practises. */
export type ProviderDetails = Partial<
  Record<Exclude<keyof ProviderInput, 'name'>, string | undefined>
>;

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

/**
 * Every doctor in the household, with their role, clinic and office, by Practitioner id. One with
 * several records is under each of their ids; `everyProvider` lists them once.
 */
export function providerDirectory(records: ProviderRecords): Map<string, Provider> {
  const orgs = new Map(records.organizations.map((o) => [o.id, o]));
  const locations = new Map(records.locations.map((l) => [l.id, l]));
  /** What one role says by itself, and the clinic and office it points to. */
  const readRole = (role: PractitionerRole | undefined) => {
    const organization = orgs.get(idOf(role?.organization, 'Organization'));
    const location = locations.get(idOf(role?.location?.[0], 'Location'));
    const details: ProviderDetails = {
      specialty: role?.specialty?.map(conceptName).find(Boolean),
      clinic: organization?.name ?? role?.organization?.display,
      address: formatAddress(location?.address),
      phone: phoneOf(role?.telecom),
    };
    return { role, organization, location, details };
  };
  const directory = new Map<string, Provider>();
  for (const practitioner of records.practitioners) {
    if (!practitioner.id) {
      continue;
    }
    const roles = records.roles.filter(
      (r) => idOf(r.practitioner, 'Practitioner') === practitioner.id && r.active !== false,
    );
    const manual = isManual(practitioner);
    const familyRole = roles.find(isManual);
    // A provider removed from the household is kept inactive (for history), not listed. One a
    // portal marks inactive stays if the family added details, so those don't vanish.
    if (practitioner.active === false && (manual || !familyRole)) {
      continue;
    }
    // Prefer the role the family entered; a portal may add others.
    const main = readRole(familyRole ?? roles[0]);
    const base = manual ? main : readRole(roles.find((r) => !isManual(r)));
    const known: ProviderDetails = {
      ...base.details,
      address:
        base.details.address ??
        formatAddress(base.organization?.address?.[0]) ??
        formatAddress(practitioner.address?.[0]),
      phone:
        base.details.phone ?? phoneOf(practitioner.telecom) ?? phoneOf(base.organization?.telecom),
    };
    const family: ProviderDetails = manual || !familyRole ? {} : main.details;
    directory.set(practitioner.id, {
      id: practitioner.id,
      otherIds: [],
      practitioner,
      role: main.role,
      organization: main.organization,
      location: main.location,
      name: practitionerName(practitioner),
      specialty: family.specialty ?? known.specialty,
      clinic: family.clinic ?? known.clinic,
      address: family.address ?? known.address ?? formatAddress(main.organization?.address?.[0]),
      phone: family.phone ?? known.phone ?? phoneOf(main.organization?.telecom),
      manual,
      overlay: manual ? undefined : { family, portal: known },
    });
  }
  return new Map(
    onePerPerson([...directory.values()]).flatMap((p) =>
      practitionerIds(p).map((id): [string, Provider] => [id, p]),
    ),
  );
}

/** Every Practitioner record of a provider. */
export const practitionerIds = (provider: Provider) => [provider.id, ...provider.otherIds];

/** Each provider once. */
export const everyProvider = (directory: ReadonlyMap<string, Provider>) => [
  ...new Set(directory.values()),
];

/** Whether any of a provider's records is among these ids. */
export const isAmong = (provider: Provider, ids: readonly string[]) =>
  practitionerIds(provider).some((id) => ids.includes(id));

/** Whether the family has added or corrected anything about a doctor from a portal. */
export const hasFamilyDetails = (provider: Provider) =>
  Object.values(provider.overlay?.family ?? {}).some(Boolean);

/**
 * What to keep as the family's own when a provider's form is saved. For a doctor from a portal,
 * that is only what differs from the portal's, so later corrections by the portal still show for
 * the rest. Something the family entered before stays theirs, even if the portal now agrees.
 */
export function familyInput(input: ProviderInput, existing?: Provider): ProviderInput {
  const overlay = existing?.overlay;
  const own = (field: keyof ProviderDetails) => {
    const typed = input[field].trim();
    return overlay &&
      typed === overlay.portal[field]?.trim() &&
      typed !== overlay.family[field]?.trim()
      ? ''
      : typed;
  };
  return {
    name: existing && overlay ? existing.name : input.name.trim(),
    specialty: own('specialty'),
    clinic: own('clinic'),
    address: own('address'),
    phone: own('phone'),
  };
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

/** The care team without this doctor, under any of their ids. An empty team is marked inactive. */
export function withoutPractitioner(
  team: CareTeam,
  ids: readonly string[],
  roles: PractitionerRole[] = [],
): CareTeam {
  const participant = (team.participant ?? []).filter(
    (p) => !ids.includes(participantPractitionerId(p, roles) ?? ''),
  );
  return {
    ...team,
    participant,
    status: participant.length > 0 ? 'active' : 'inactive',
  };
}

/** The members (by id) whose active care teams include this doctor, under any of their ids. */
export function membersSeeing(
  practitionerIds: readonly string[],
  careTeams: CareTeam[],
  roles: PractitionerRole[] = [],
): Set<string> {
  const members = new Set<string>();
  for (const team of careTeams) {
    const patientId = idOf(team.subject, 'Patient');
    if (
      patientId &&
      team.status === 'active' &&
      careTeamPractitionerIds(team, roles).some((id) => practitionerIds.includes(id))
    ) {
      members.add(patientId);
    }
  }
  return members;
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
    if (provider && !isAmong(provider, onTeam)) {
      found.set(provider.id, provider);
    }
  }
  return [...found.values()].sort(byName);
}
