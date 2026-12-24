import { AccessPolicyTags } from '@boshi/fhir-model';
import { createReference, type MedplumClient } from '@medplum/core';
import type {
  AccessPolicy,
  AccessPolicyResource,
  ProjectMembership,
  ProjectMembershipAccess,
  Reference,
} from '@medplum/fhirtypes';

/**
 * Who sees whom (PRD Key Logic 3, ADR-020), as Medplum access policies on each login's membership.
 *
 * - "Everyone": Medplum's own default policy for the household (its "Practitioner" policy for
 *   people who are not admins, its "Admin" policy for admins). Members added later are included.
 * - "Only some members": Boshi's "one member" policy once per chosen member, with that member as
 *   the policy's `patient` parameter, plus Boshi's "shared records" policy. Access policies only
 *   ever add access, so anything not listed is out of reach, including members added later.
 *
 * Admins always see everyone: they can edit memberships and policies, so a limit on them would
 * not hold.
 */
export type Sharing = { kind: 'everyone' } | { kind: 'some'; patientIds: string[] };

export interface SharingPolicies {
  /** Medplum's default policy for people who are not admins: everything, but Bots and apps read-only. */
  everyone: Reference<AccessPolicy>;
  /** Medplum's default policy for admins. */
  admin: Reference<AccessPolicy>;
  /** Boshi: everything in one member's compartment (their Patient and every record about them). */
  oneMember: Reference<AccessPolicy>;
  /** Boshi: records that belong to no one member. */
  sharedRecords: Reference<AccessPolicy>;
}

/**
 * One member's records: every resource in their FHIR patient compartment, which Medplum works out
 * from each record's references to the patient (subject, patient, etc.). `%patient` is filled in
 * from the membership's access parameter at sign-in.
 */
export function buildOneMemberPolicy(): AccessPolicy {
  return {
    resourceType: 'AccessPolicy',
    meta: { tag: [AccessPolicyTags.oneMember] },
    name: 'Boshi: one family member',
    resource: [{ resourceType: '*', criteria: '*?_compartment=%patient' }],
  };
}

/** Records that belong to no one member, which everyone who signs in needs. */
export function buildSharedRecordsPolicy(): AccessPolicy {
  return {
    resourceType: 'AccessPolicy',
    meta: { tag: [AccessPolicyTags.sharedRecords] },
    name: 'Boshi: shared household records',
    resource: [
      // Doctors, clinics and medicines, from portals or added by hand.
      { resourceType: 'Practitioner' },
      { resourceType: 'PractitionerRole' },
      { resourceType: 'Organization' },
      { resourceType: 'Location' },
      { resourceType: 'HealthcareService' },
      { resourceType: 'Medication' },
      // Manual-entry forms and the codes they use.
      { resourceType: 'Questionnaire', interaction: READ },
      { resourceType: 'ValueSet', interaction: READ },
      { resourceType: 'CodeSystem', interaction: READ },
      // Uploaded files. Medplum cannot limit Binary by member; a file is protected by its
      // securityContext (the record it belongs to), which uploads must set.
      { resourceType: 'Binary', interaction: ['create', 'read', 'vread'] },
    ],
  };
}

const READ: AccessPolicyResource['interaction'] = ['read', 'vread', 'search', 'history'];

const hasTag = (policy: AccessPolicy, tag: { system: string; code: string }) =>
  !!policy.meta?.tag?.some((t) => t.system === tag.system && t.code === tag.code);

const ref = (reference: Reference | undefined) => reference?.reference;

/** All the policy references on a membership, in one list. */
function membershipAccess(membership: ProjectMembership): ProjectMembershipAccess[] {
  return [
    ...(membership.accessPolicy ? [{ policy: membership.accessPolicy }] : []),
    ...(membership.access ?? []),
  ];
}

/**
 * Reads what a membership can see. Returns undefined for access that Boshi did not set up
 * (e.g. changed in Medplum's admin app), which the app shows as "custom" and does not guess at.
 */
export function readSharing(
  membership: ProjectMembership,
  policies: SharingPolicies,
): Sharing | undefined {
  const access = membershipAccess(membership);
  if (membership.admin) {
    return { kind: 'everyone' };
  }
  if (
    access.some((a) =>
      [ref(policies.everyone), ref(policies.admin)].includes(ref(a.policy) ?? 'none'),
    )
  ) {
    return { kind: 'everyone' };
  }
  if (access.length === 0) {
    // No policy at all means unlimited access in Medplum 5 (until v6 rejects it).
    return { kind: 'everyone' };
  }
  const patientIds: string[] = [];
  for (const entry of access) {
    const policy = ref(entry.policy);
    if (policy === ref(policies.sharedRecords)) {
      continue;
    }
    const patient = entry.parameter?.find((p) => p.name === 'patient')?.valueReference?.reference;
    if (policy !== ref(policies.oneMember) || !patient?.startsWith('Patient/')) {
      return undefined;
    }
    patientIds.push(patient.slice('Patient/'.length));
  }
  return { kind: 'some', patientIds: [...new Set(patientIds)] };
}

/**
 * The membership access for a sharing choice. A person always sees their own record
 * (`ownPatientId`), whatever else is chosen.
 */
export function buildMembershipAccess(
  sharing: Sharing,
  admin: boolean,
  policies: SharingPolicies,
  ownPatientId?: string,
): ProjectMembershipAccess[] {
  if (admin) {
    return [{ policy: policies.admin }];
  }
  if (sharing.kind === 'everyone') {
    return [{ policy: policies.everyone }];
  }
  const ids = [...new Set([...(ownPatientId ? [ownPatientId] : []), ...sharing.patientIds])];
  return [
    { policy: policies.sharedRecords },
    ...ids.map((id) => ({
      policy: policies.oneMember,
      parameter: [{ name: 'patient', valueReference: { reference: `Patient/${id}` } }],
    })),
  ];
}

/**
 * Returns the membership with its access replaced. `accessPolicy` is dropped, because Medplum adds
 * it to `access` and policies only ever add access: leaving an old one would undo a limit.
 */
export function applySharing(
  membership: ProjectMembership,
  sharing: Sharing,
  admin: boolean,
  policies: SharingPolicies,
): ProjectMembership {
  const rest = { ...membership };
  delete rest.accessPolicy;
  return {
    ...rest,
    admin,
    access: buildMembershipAccess(sharing, admin, policies, ownPatientId(membership)),
  };
}

/** The member a login belongs to, when its profile is a Patient (every invited parent's is). */
export function ownPatientId(membership: ProjectMembership): string | undefined {
  const profile = membership.profile.reference;
  return profile?.startsWith('Patient/') ? profile.slice('Patient/'.length) : undefined;
}

/**
 * Finds the household's access policies, creating Boshi's own the first time.
 * Needs a household admin (only admins can read the Project and write access policies).
 */
export async function loadSharingPolicies(
  medplum: MedplumClient,
  projectId: string,
): Promise<SharingPolicies> {
  const project = await medplum.readResource('Project', projectId);
  const defaults = project.defaultAccessPolicies ?? [];
  const everyone = defaults.find((p) => p.profileType === 'Practitioner')?.accessPolicy;
  const admin = defaults.find((p) => p.profileType === 'Admin')?.accessPolicy;
  if (!everyone || !admin) {
    throw new Error(
      "This household is missing Medplum's default access rules, so sharing can't be changed here.",
    );
  }
  const existing = await medplum.searchResources(
    'AccessPolicy',
    { _count: '100' },
    { cache: 'no-cache' },
  );
  const find = async (tag: { system: string; code: string }, build: () => AccessPolicy) => {
    const found = existing.find((p) => hasTag(p, tag));
    return createReference(found ?? (await medplum.createResource(build())));
  };
  return {
    everyone,
    admin,
    oneMember: await find(AccessPolicyTags.oneMember, buildOneMemberPolicy),
    sharedRecords: await find(AccessPolicyTags.sharedRecords, buildSharedRecordsPolicy),
  };
}
