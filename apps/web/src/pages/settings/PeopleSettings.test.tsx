import type { MedplumClient } from '@medplum/core';
import type { ProjectMembership, Resource } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test-utils.tsx';
import { PeopleSettings } from './PeopleSettings.tsx';

const asResults = (resources: Resource[]) =>
  Object.assign(resources, { bundle: { resourceType: 'Bundle', type: 'searchset' } }) as never;

/** A MockClient signed in as the household admin (John), with Jane invited but not joined. */
function householdAdmin(): MedplumClient {
  const medplum = new MockClient();
  const projectId = medplum.getProject()?.id ?? '';
  const myMembershipId = medplum.getProjectMembership()?.id ?? '';
  vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(true);
  vi.spyOn(medplum, 'readResource').mockResolvedValue({
    resourceType: 'Project',
    id: projectId,
    name: 'Doe Family',
    owner: { reference: 'User/u-john' },
    defaultAccessPolicies: [
      { profileType: 'Practitioner', accessPolicy: { reference: 'AccessPolicy/practitioner' } },
      { profileType: 'Admin', accessPolicy: { reference: 'AccessPolicy/admin' } },
    ],
  } as never);
  const memberships: ProjectMembership[] = [
    {
      resourceType: 'ProjectMembership',
      id: myMembershipId,
      project: { reference: `Project/${projectId}` },
      user: { reference: 'User/u-john', display: 'john@example.com' },
      profile: { reference: 'Practitioner/pr-john', display: 'John Doe' },
      admin: true,
    },
    {
      resourceType: 'ProjectMembership',
      id: 'm-jane',
      project: { reference: `Project/${projectId}` },
      user: { reference: 'User/u-jane' },
      profile: { reference: 'Patient/jane' },
      access: [{ policy: { reference: 'AccessPolicy/practitioner' } }],
    },
  ];
  const searches: Record<string, Resource[]> = {
    ProjectMembership: memberships,
    User: [
      {
        resourceType: 'User',
        id: 'u-jane',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    ],
    Patient: [
      { resourceType: 'Patient', id: 'jane', name: [{ given: ['Jane'], family: 'Doe' }] },
      { resourceType: 'Patient', id: 'mei', name: [{ given: ['Mei'], family: 'Doe' }] },
      { resourceType: 'Patient', id: 'sam', name: [{ given: ['Sam'], family: 'Doe' }] },
    ],
    AccessPolicy: [
      {
        resourceType: 'AccessPolicy',
        id: 'one',
        meta: {
          tag: [
            { system: 'https://boshihealth.com/fhir/CodeSystem/access-policy', code: 'one-member' },
          ],
        },
      },
      {
        resourceType: 'AccessPolicy',
        id: 'shared',
        meta: {
          tag: [
            {
              system: 'https://boshihealth.com/fhir/CodeSystem/access-policy',
              code: 'shared-records',
            },
          ],
        },
      },
    ],
    UserSecurityRequest: [
      {
        resourceType: 'UserSecurityRequest',
        id: 'r1',
        secret: 'sec',
        type: 'invite',
        user: { reference: 'User/u-sam' },
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    ],
  };
  vi.spyOn(medplum, 'searchResources').mockImplementation(((type: string) =>
    Promise.resolve(asResults(searches[type] ?? []))) as never);
  return medplum;
}

describe('PeopleSettings', () => {
  it('tells people who are not admins that only admins manage people', () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(false);
    renderWithProviders(<PeopleSettings />, { medplum });
    expect(screen.getByText(/Only household admins/)).toBeDefined();
  });

  it('lists who can sign in, with admin and pending status', async () => {
    renderWithProviders(<PeopleSettings />, { medplum: householdAdmin() });
    expect(await screen.findByText('Jane Doe')).toBeDefined();
    expect(screen.getByText('John Doe')).toBeDefined();
    expect(screen.getByText('Admin')).toBeDefined();
    expect(screen.getByText('Hasn’t joined yet')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Get invite link' })).toBeDefined();
  });

  it('invites a family member and shows the link to send', async () => {
    const medplum = householdAdmin();
    const invite = vi.spyOn(medplum, 'invite').mockResolvedValue({
      resourceType: 'ProjectMembership',
      id: 'm-sam',
      project: { reference: 'Project/x' },
      user: { reference: 'User/u-sam' },
      profile: { reference: 'Patient/sam' },
    });
    const user = userEvent.setup();
    renderWithProviders(<PeopleSettings />, { medplum });

    await user.click(await screen.findByRole('button', { name: 'Invite someone' }));
    // Jane already has a login, so she is not offered again.
    const who = screen.getByLabelText('Who are you inviting?');
    expect(within(who).queryByText('Jane Doe')).toBeNull();
    await user.selectOptions(who, 'sam');
    await user.type(screen.getByLabelText(/Their email/), 'sam@example.com');
    await user.click(screen.getByLabelText('Only some members'));
    await user.click(screen.getByLabelText('Mei Doe'));
    await user.click(screen.getByRole('button', { name: 'Create invite link' }));

    await waitFor(() => {
      expect(invite).toHaveBeenCalled();
    });
    const body = invite.mock.calls[0]?.[1];
    expect(body).toMatchObject({
      firstName: 'Sam',
      lastName: 'Doe',
      email: 'sam@example.com',
      sendEmail: false,
    });
    expect(
      body?.membership?.access?.map((a) => a.parameter?.[0]?.valueReference?.reference),
    ).toEqual([undefined, 'Patient/sam', 'Patient/mei']);
    const link = await screen.findByLabelText<HTMLInputElement>('Link');
    expect(link.value).toMatch(/\/setpassword\/r1\/sec\?household=.+&email=sam%40example.com$/);
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeDefined();
  });
});
