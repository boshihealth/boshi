import type { ProjectMembership } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { chooseMembership } from './auth.ts';
import { unwrapProject } from './setup.ts';

const membership = (id: string, projectId: string, projectName: string): ProjectMembership => ({
  resourceType: 'ProjectMembership',
  id,
  project: { reference: `Project/${projectId}`, display: projectName },
  user: { reference: 'User/u1' },
  profile: { reference: 'Practitioner/p1' },
});

const superAdmin = membership('m-admin', 'p-admin', 'Super Admin');
const household = membership('m-home', 'p-home', 'The Shen family');
const otherHousehold = membership('m-other', 'p-other', 'Grandparents');

describe('chooseMembership', () => {
  it('prefers a household over the server admin project', () => {
    expect(chooseMembership([superAdmin, household])).toBe(household);
  });

  it('falls back to the admin project when there is no household (fresh server)', () => {
    expect(chooseMembership([superAdmin])).toBe(superAdmin);
  });

  it('picks the requested project when given one', () => {
    expect(chooseMembership([superAdmin, household, otherHousehold], 'p-other')).toBe(
      otherHousehold,
    );
  });
});

describe('unwrapProject', () => {
  it('accepts a Project returned directly', () => {
    expect(unwrapProject({ resourceType: 'Project', id: 'p1', name: 'Shen' }).id).toBe('p1');
  });

  it('accepts a Project wrapped in Parameters', () => {
    expect(
      unwrapProject({
        resourceType: 'Parameters',
        parameter: [
          { name: 'return', resource: { resourceType: 'Project', id: 'p2', name: 'Shen' } },
        ],
      }).id,
    ).toBe('p2');
  });

  it('rejects anything else', () => {
    expect(() => unwrapProject({ resourceType: 'Parameters', parameter: [] })).toThrow();
  });
});
