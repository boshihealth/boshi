import type { MedplumClient } from '@medplum/core';
import type { ProjectMembership, Resource } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test-utils.tsx';
import { PeopleSettings } from './PeopleSettings.tsx';

/** The address a fetch call was made to. */
function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

const asResults = (resources: Resource[]) =>
  Object.assign(resources, { bundle: { resourceType: 'Bundle', type: 'searchset' } }) as never;

/** A MockClient signed in as the household admin (John), with Jane invited but not joined. */
function householdAdmin(): MedplumClient {
  const medplum = new MockClient();
  const projectId = medplum.getProject()?.id ?? '';
  const myMembershipId = 'm-john';
  vi.spyOn(medplum, 'getProjectMembership').mockReturnValue({
    resourceType: 'ProjectMembership',
    id: myMembershipId,
    project: { reference: `Project/${projectId}` },
    user: { reference: 'User/u-john' },
    profile: { reference: 'Practitioner/pr-john' },
  });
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
  };
  vi.spyOn(medplum, 'searchResources').mockImplementation(((type: string) =>
    Promise.resolve(asResults(searches[type] ?? []))) as never);
  return medplum;
}

const LINK = {
  url: 'https://boshi.example/setpassword/r1/s1?email=sam%40example.com',
  expiresAt: '2026-12-31T15:00:00Z',
};

interface Reply {
  status: number;
  body: unknown;
}
let replies: Record<string, Reply | undefined>;
let calls: { method: string; path: string; body: unknown }[];

/** Stands in for the accounts service at /api/accounts. */
beforeEach(() => {
  vi.spyOn(MockClient.prototype, 'getAccessToken').mockReturnValue('test-token');
  calls = [];
  replies = {
    'GET /api/accounts/memberships': {
      status: 200,
      body: {
        logins: [
          {
            membershipId: 'm-jane',
            joined: false,
            invite: { expiresAt: '2026-12-31T15:00:00Z', expired: false },
            canSendLink: true,
          },
        ],
      },
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = urlOf(input);
      calls.push({ method, path, body: init?.body ? JSON.parse(init.body as string) : undefined });
      const reply = replies[`${method} ${path}`] ?? {
        status: 404,
        body: { error: 'not_found', message: 'Not found.' },
      };
      return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status }));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Adds the signed-in admin (John) to the service's answer, joined. */
function withJohn(medplum: MedplumClient, joinedJane = false) {
  replies['GET /api/accounts/memberships'] = {
    status: 200,
    body: {
      logins: [
        { membershipId: 'm-john', joined: true, canSendLink: true },
        joinedJane
          ? { membershipId: 'm-jane', joined: true, canSendLink: true }
          : {
              membershipId: 'm-jane',
              joined: false,
              invite: { expiresAt: '2026-12-20T15:00:00Z', expired: true },
              canSendLink: true,
            },
      ],
    },
  };
}

describe('PeopleSettings', () => {
  it('shows people who are not admins only their own login', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'get').mockResolvedValue({ user: { email: 'sam@example.com' } });
    vi.spyOn(medplum, 'isProjectAdmin').mockReturnValue(false);
    renderWithProviders(<PeopleSettings />, { medplum });
    expect(screen.getByText(/Only household admins/)).toBeDefined();
    expect(await screen.findByText('sam@example.com')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Change email' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Change password' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Invite someone' })).toBeNull();
  });

  it('lists who can sign in, with admin status and when invites expire', async () => {
    renderWithProviders(<PeopleSettings />, { medplum: householdAdmin() });
    expect(await screen.findByText('Jane Doe')).toBeDefined();
    expect(screen.getByText('(you)')).toBeDefined();
    expect(screen.getByText('Admin')).toBeDefined();
    expect(screen.getByText('Invite expires Dec 31')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Send a new invite' })).toBeDefined();
  });

  it('says when someone is the same person in other households', async () => {
    const medplum = householdAdmin();
    replies['GET /api/accounts/memberships'] = {
      status: 200,
      body: {
        logins: [
          { membershipId: 'm-jane', joined: true, canSendLink: false, alsoIn: ['Lee', 'Kim'] },
        ],
      },
    };
    renderWithProviders(<PeopleSettings />, { medplum });
    expect(
      await screen.findByText('Also in the Lee and Kim households, as the same person.'),
    ).toBeDefined();
  });

  it('sends a new invite when the old one expired', async () => {
    const medplum = householdAdmin();
    withJohn(medplum);
    replies['POST /api/accounts/memberships/m-jane/invite'] = { status: 200, body: { link: LINK } };
    const user = userEvent.setup();
    renderWithProviders(<PeopleSettings />, { medplum });

    expect(await screen.findByText('Invite expired')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Send a new invite' }));

    const link = await screen.findByLabelText<HTMLInputElement>('Link');
    expect(link.value).toBe(LINK.url);
    expect(screen.getByText(/before this one no longer work/)).toBeDefined();
  });

  it('changes the email of someone who hasn’t joined, and gives a new invite', async () => {
    const medplum = householdAdmin();
    withJohn(medplum);
    replies['POST /api/accounts/memberships/m-jane/email'] = {
      status: 200,
      body: { email: 'jane@new.example' },
    };
    replies['POST /api/accounts/memberships/m-jane/invite'] = { status: 200, body: { link: LINK } };
    const user = userEvent.setup();
    renderWithProviders(<PeopleSettings />, { medplum });

    // Only Jane can be managed: "you" get buttons for your own login instead.
    await user.click(await screen.findByRole('button', { name: 'Manage' }));
    const manage = within(await screen.findByRole('dialog', { name: 'Jane Doe' }));
    await user.click(manage.getByRole('button', { name: 'Change email' }));
    const change = within(await screen.findByRole('dialog', { name: 'Change Jane’s email' }));
    await user.type(change.getByLabelText(/New email/), 'Jane@new.example');
    await user.click(change.getByRole('button', { name: 'Save' }));

    expect((await screen.findByLabelText<HTMLInputElement>('Link')).value).toBe(LINK.url);
    expect(calls.find((c) => c.path.endsWith('/email'))?.body).toEqual({
      email: 'jane@new.example',
    });
  });

  it('resets a password only after the admin confirms', async () => {
    const medplum = householdAdmin();
    withJohn(medplum, true);
    replies['POST /api/accounts/memberships/m-jane/password-reset'] = {
      status: 200,
      body: { link: LINK },
    };
    const user = userEvent.setup();
    renderWithProviders(<PeopleSettings />, { medplum });

    // Only Jane gets the button: not "you".
    const reset = await screen.findAllByRole('button', { name: 'Reset password' });
    expect(reset).toHaveLength(1);
    const [janeReset] = reset;
    if (!janeReset) throw new Error('missing button');
    await user.click(janeReset);
    expect(await screen.findByText(/It works once, for 24 hours/)).toBeDefined();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Make reset link' }));

    expect((await screen.findByLabelText<HTMLInputElement>('Link')).value).toBe(LINK.url);
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      '/api/accounts/memberships/m-jane/password-reset',
    ]);
  });

  it('still lists people when the accounts service is down, but offers no links', async () => {
    replies['GET /api/accounts/memberships'] = { status: 502, body: '' };
    renderWithProviders(<PeopleSettings />, { medplum: householdAdmin() });
    expect(await screen.findByText('Jane Doe')).toBeDefined();
    expect(screen.getByText(/accounts service isn’t answering/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Send a new invite' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset password' })).toBeNull();
  });

  it('invites a family member and shows the link to send', async () => {
    const medplum = householdAdmin();
    replies['POST /api/accounts/invites'] = {
      status: 200,
      body: { kind: 'link', membershipId: 'm-sam', link: LINK },
    };
    const user = userEvent.setup();
    renderWithProviders(<PeopleSettings />, { medplum });

    await user.click(await screen.findByRole('button', { name: 'Invite someone' }));
    // Jane already has a login, so she is not offered again.
    const who = await screen.findByLabelText(/Who are you inviting/);
    expect(within(who).queryByText('Jane Doe')).toBeNull();
    await user.selectOptions(who, 'sam');
    await user.type(screen.getByLabelText(/Their email/), 'sam@example.com');
    await user.click(screen.getByLabelText('Only some members'));
    await user.click(screen.getByLabelText('Mei Doe'));
    await user.click(screen.getByRole('button', { name: 'Create invite link' }));

    const link = await screen.findByLabelText<HTMLInputElement>('Link');
    expect(link.value).toBe(LINK.url);
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeDefined();
    expect(screen.getByText(/The link works once, until Dec 31/)).toBeDefined();
    const body = calls.find((c) => c.path === '/api/accounts/invites')?.body as {
      access: { parameter?: { valueReference?: { reference?: string } }[] }[];
    };
    expect(body).toMatchObject({
      firstName: 'Sam',
      lastName: 'Doe',
      email: 'sam@example.com',
      patientId: 'sam',
      admin: false,
    });
    expect(body.access.map((a) => a.parameter?.[0]?.valueReference?.reference)).toEqual([
      undefined,
      'Patient/sam',
      'Patient/mei',
    ]);
  });

  it('says plainly when the person already has a login on this server', async () => {
    const medplum = householdAdmin();
    replies['POST /api/accounts/invites'] = {
      status: 200,
      body: { kind: 'existing', membershipId: 'm-sam' },
    };
    const user = userEvent.setup();
    renderWithProviders(<PeopleSettings />, { medplum });

    await user.click(await screen.findByRole('button', { name: 'Invite someone' }));
    await user.selectOptions(await screen.findByLabelText(/Who are you inviting/), 'sam');
    await user.type(screen.getByLabelText(/Their email/), 'sam@example.com');
    await user.click(screen.getByRole('button', { name: 'Create invite link' }));

    expect(await screen.findByText(/already has a Boshi Health login/)).toBeDefined();
    expect(screen.getByText(/sign in with their existing password/)).toBeDefined();
    expect(screen.queryByLabelText('Link')).toBeNull();
  });

  it('lets an admin from before this change link themself to their family member', async () => {
    const medplum = householdAdmin();
    const myMembershipId = 'm-john';
    vi.spyOn(medplum, 'getProjectMembership').mockReturnValue({
      resourceType: 'ProjectMembership',
      id: myMembershipId,
      project: { reference: 'Project/x' },
      user: { reference: 'User/u-john' },
      profile: { reference: 'Practitioner/pr-john' },
    });
    const read = vi.spyOn(medplum, 'readResource');
    read.mockImplementation(((type: string) =>
      Promise.resolve(
        type === 'ProjectMembership'
          ? {
              resourceType: 'ProjectMembership',
              id: myMembershipId,
              project: { reference: 'Project/x' },
              user: { reference: 'User/u-john' },
              profile: { reference: 'Practitioner/pr-john' },
              admin: true,
              accessPolicy: { reference: 'AccessPolicy/admin' },
            }
          : {
              resourceType: 'Project',
              id: 'x',
              name: 'Doe Family',
              defaultAccessPolicies: [
                { profileType: 'Practitioner', accessPolicy: { reference: 'AccessPolicy/p' } },
                { profileType: 'Admin', accessPolicy: { reference: 'AccessPolicy/admin' } },
              ],
            },
      )) as never);
    const update = vi
      .spyOn(medplum, 'updateResource')
      .mockImplementation((r) => Promise.resolve(r as never));
    const remove = vi.spyOn(medplum, 'deleteResource').mockResolvedValue(undefined);
    vi.spyOn(medplum, 'setActiveLogin').mockResolvedValue();
    const user = userEvent.setup();
    renderWithProviders(<PeopleSettings />, { medplum });

    const select = await screen.findByLabelText('Which family member are you?');
    // Jane has her own login, so only the others are offered.
    expect(within(select).queryByText('Jane Doe')).toBeNull();
    await user.selectOptions(select, 'mei');
    await user.click(screen.getByRole('button', { name: 'This is me' }));

    await waitFor(() => {
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          id: myMembershipId,
          profile: { reference: 'Patient/mei', display: 'Mei Doe' },
          admin: true,
          accessPolicy: { reference: 'AccessPolicy/admin' },
        }),
      );
    });
    expect(remove).toHaveBeenCalledWith('Practitioner', 'pr-john');
  });
});
