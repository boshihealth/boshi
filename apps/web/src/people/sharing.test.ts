import { AccessPolicyTags } from '@boshi/fhir-model';
import type { ProjectMembership } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  applySharing,
  buildMembershipAccess,
  buildOneMemberPolicy,
  buildSharedRecordsPolicy,
  readSharing,
  type SharingPolicies,
} from './sharing.ts';

const policies: SharingPolicies = {
  everyone: { reference: 'AccessPolicy/practitioner-default' },
  admin: { reference: 'AccessPolicy/admin-default' },
  oneMember: { reference: 'AccessPolicy/one-member' },
  sharedRecords: { reference: 'AccessPolicy/shared' },
};

const jane: ProjectMembership = {
  resourceType: 'ProjectMembership',
  id: 'm-jane',
  project: { reference: 'Project/p1' },
  user: { reference: 'User/u-jane' },
  profile: { reference: 'Patient/jane' },
};

describe('the one-member policy', () => {
  it("covers everything in the member's patient compartment, whatever the record type", () => {
    const policy = buildOneMemberPolicy();
    expect(policy.meta?.tag).toEqual([AccessPolicyTags.oneMember]);
    expect(policy.resource).toEqual([{ resourceType: '*', criteria: '*?_compartment=%patient' }]);
  });

  it('never grants Patient on its own in the shared policy', () => {
    const types = buildSharedRecordsPolicy().resource?.map((r) => r.resourceType);
    expect(types).not.toContain('Patient');
    expect(types).not.toContain('*');
  });
});

describe('buildMembershipAccess', () => {
  it("uses Medplum's default policy for everyone", () => {
    expect(buildMembershipAccess({ kind: 'everyone' }, false, policies, 'jane')).toEqual([
      { policy: policies.everyone },
    ]);
  });

  it('gives admins the admin policy, whatever was chosen', () => {
    expect(
      buildMembershipAccess({ kind: 'some', patientIds: ['mei'] }, true, policies, 'jane'),
    ).toEqual([{ policy: policies.admin }]);
  });

  it('lists each chosen member, plus the person themself and shared records', () => {
    const access = buildMembershipAccess(
      { kind: 'some', patientIds: ['mei', 'jane'] },
      false,
      policies,
      'jane',
    );
    expect(access).toEqual([
      { policy: policies.sharedRecords },
      {
        policy: policies.oneMember,
        parameter: [{ name: 'patient', valueReference: { reference: 'Patient/jane' } }],
      },
      {
        policy: policies.oneMember,
        parameter: [{ name: 'patient', valueReference: { reference: 'Patient/mei' } }],
      },
    ]);
  });
});

describe('readSharing', () => {
  it('reads back what applySharing wrote', () => {
    const some = applySharing(jane, { kind: 'some', patientIds: ['mei'] }, false, policies);
    expect(readSharing(some, policies)).toEqual({ kind: 'some', patientIds: ['jane', 'mei'] });
    const everyone = applySharing(jane, { kind: 'everyone' }, false, policies);
    expect(readSharing(everyone, policies)).toEqual({ kind: 'everyone' });
  });

  it('treats admins as seeing everyone', () => {
    expect(
      readSharing(
        { ...jane, admin: true, accessPolicy: { reference: 'AccessPolicy/x' } },
        policies,
      ),
    ).toEqual({
      kind: 'everyone',
    });
  });

  it("returns undefined for access Boshi didn't set up", () => {
    expect(
      readSharing({ ...jane, accessPolicy: { reference: 'AccessPolicy/custom' } }, policies),
    ).toBeUndefined();
  });
});

describe('applySharing', () => {
  it('drops an old accessPolicy, which would otherwise widen a limit', () => {
    const updated = applySharing(
      { ...jane, accessPolicy: policies.everyone },
      { kind: 'some', patientIds: [] },
      false,
      policies,
    );
    expect(updated.accessPolicy).toBeUndefined();
    expect(updated.access?.map((a) => a.policy.reference)).toEqual([
      'AccessPolicy/shared',
      'AccessPolicy/one-member',
    ]);
  });
});
