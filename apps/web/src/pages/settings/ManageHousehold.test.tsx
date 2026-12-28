import { MockClient } from '@medplum/mock';
import type { ProjectMembership } from '@medplum/fhirtypes';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMyHouseholds } from '../../households/linked.ts';
import {
  cancelHandOver,
  createHouseholdFor,
  deleteHousehold,
  loadHandOver,
  runsServer,
  startHandOver,
} from '../../households/manage-household.ts';
import { MembersProvider } from '../../members/MembersContext.tsx';
import type { InviteResult } from '../../people/people.ts';
import { renderWithProviders } from '../../test-utils.tsx';
import { HouseholdLinks } from './HouseholdLinks.tsx';

vi.mock('../../households/manage-household.ts');
vi.mock('../../households/linked.ts', async (original) => ({
  ...(await original<object>()),
  loadMyHouseholds: vi.fn(),
}));

const link: InviteResult = {
  kind: 'link',
  membershipId: 'm2',
  link: { url: 'https://boshi.example/setpassword/a/b', expiresAt: '2027-01-04T12:00:00Z' },
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.mocked(loadMyHouseholds).mockResolvedValue([
    { householdId: 'doe', name: 'Doe Family', patientId: 'john', admin: true, current: true },
  ]);
  vi.mocked(loadHandOver).mockResolvedValue({ allowed: true });
  vi.mocked(runsServer).mockResolvedValue(true);
});

/** The person signed in is John Doe; Sam Doe has a login too. */
async function show(isAdmin = true) {
  const medplum = new MockClient();
  const add = (given: string) =>
    medplum.createResource({ resourceType: 'Patient', name: [{ given: [given], family: 'Doe' }] });
  const john = await add('John');
  const sam = await add('Sam');
  const membership = (id: string, patientId: string) =>
    ({ id, profile: { reference: `Patient/${patientId}` } }) as ProjectMembership;
  const mine = membership('mine', john.id);
  vi.spyOn(medplum, 'searchResources').mockImplementation(((type: string) =>
    Promise.resolve(
      type === 'Patient' ? [john, sam] : [mine, membership('sams', sam.id)],
    )) as unknown as typeof medplum.searchResources);
  vi.spyOn(medplum, 'getProjectMembership').mockReturnValue(mine);
  vi.spyOn(medplum, 'getProject').mockReturnValue({
    resourceType: 'Project',
    id: 'doe',
    name: 'Doe Family',
  });
  const onUsersChanged = vi.fn();
  renderWithProviders(
    <MembersProvider>
      <HouseholdLinks isAdmin={isAdmin} onUsersChanged={onUsersChanged} />
    </MembersProvider>,
    { medplum },
  );
  return { john, sam, onUsersChanged };
}

const click = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name }));
};
const dialogNamed = async (name: string) => within(await screen.findByRole('dialog', { name }));

describe('handing over', () => {
  it('gives a link for the member the owner signs in as', async () => {
    vi.mocked(startHandOver).mockResolvedValue(link);
    const { john, onUsersChanged } = await show();
    await click('Hand over household');
    const dialog = await dialogNamed('Hand over Doe Family');
    const who = await dialog.findByLabelText(/Who takes over/);
    await click('Hand over');
    expect(dialog.getByText('Choose a family member.')).toBeDefined();
    await dialog.findByRole('option', { name: 'John Doe' });
    await userEvent.selectOptions(who, 'John Doe');
    await userEvent.type(dialog.getByLabelText(/Their email/), ' john@example.com ');
    await click('Hand over');
    const waiting = await dialogNamed('Waiting for John');
    expect(waiting.getByDisplayValue(/setpassword/)).toBeDefined();
    expect(vi.mocked(startHandOver).mock.calls[0]?.[1]).toEqual({
      patientId: john.id,
      email: 'john@example.com',
    });
    expect(onUsersChanged).toHaveBeenCalled();
  });

  it('asks for no email when they can already sign in', async () => {
    vi.mocked(startHandOver).mockResolvedValue({ kind: 'existing', membershipId: 'sams' });
    const { sam } = await show();
    await click('Hand over household');
    const dialog = await dialogNamed('Hand over Doe Family');
    await dialog.findByRole('option', { name: 'Sam Doe' });
    await userEvent.selectOptions(dialog.getByLabelText(/Who takes over/), 'Sam Doe');
    expect(dialog.queryByLabelText(/Their email/)).toBeNull();
    await click('Hand over');
    expect(await screen.findByText(/already has a login here/)).toBeDefined();
    expect(vi.mocked(startHandOver).mock.calls[0]?.[1]).toEqual({ patientId: sam.id });
  });

  it('shows one under way, which can be cancelled', async () => {
    vi.mocked(loadHandOver).mockResolvedValueOnce({
      allowed: true,
      pending: { membershipId: 'm2', name: 'John Doe', email: 'john@example.com', joined: false },
    });
    await show();
    expect(await screen.findByText('Being handed over to John Doe')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Hand over household' })).toBeNull();
    await click('Cancel hand-over');
    expect(await screen.findByRole('button', { name: 'Hand over household' })).toBeDefined();
    expect(cancelHandOver).toHaveBeenCalledTimes(1);
  });

  it('is only for whoever set the household up; its other admins can still delete it', async () => {
    vi.mocked(loadHandOver).mockResolvedValue({ allowed: false });
    await show();
    expect(await screen.findByRole('button', { name: 'Delete household' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Hand over household' })).toBeNull();
  });

  it('offers neither to someone who isn’t an admin', async () => {
    await show(false);
    await screen.findByRole('button', { name: 'Add new household' });
    expect(screen.queryByRole('button', { name: 'Hand over household' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete household' })).toBeNull();
    expect(loadHandOver).not.toHaveBeenCalled();
  });
});

describe('a household for someone else', () => {
  it('gives a link to send, once everything is filled in', async () => {
    vi.mocked(createHouseholdFor).mockResolvedValue(link);
    await show();
    await click('Add new household');
    const dialog = await dialogNamed('Add new household');
    await userEvent.click(await dialog.findByText('For someone else'));
    await click('Create');
    expect(dialog.getByText('Add their email address.')).toBeDefined();
    await userEvent.type(dialog.getByLabelText(/Household name/), 'Lee Family');
    await userEvent.type(dialog.getByLabelText(/Their first name/), 'Mei');
    await userEvent.type(dialog.getByLabelText(/Their last name/), 'Lee');
    await userEvent.type(dialog.getByLabelText(/Their email/), 'mei@example.com');
    await click('Create');
    expect(await dialog.findByText(/you’re not in it/)).toBeDefined();
    expect(dialog.getByDisplayValue(/setpassword/)).toBeDefined();
    expect(vi.mocked(createHouseholdFor).mock.calls[0]?.[1]).toEqual({
      name: 'Lee Family',
      firstName: 'Mei',
      lastName: 'Lee',
      email: 'mei@example.com',
    });
  });

  it('is only offered to whoever runs the server', async () => {
    vi.mocked(runsServer).mockResolvedValue(false);
    await show();
    await click('Add new household');
    const dialog = await dialogNamed('Add new household');
    expect(dialog.getByRole('button', { name: 'Create and open' })).toBeDefined();
    expect(dialog.queryByText('For someone else')).toBeNull();
  });
});

describe('deleting the household', () => {
  it('needs its name typed', async () => {
    vi.mocked(deleteHousehold).mockResolvedValue(true);
    await show();
    await click('Delete household');
    const dialog = await dialogNamed('Delete Doe Family?');
    const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete for good' });
    const name = dialog.getByLabelText('Type Doe Family to confirm');
    await userEvent.type(name, 'Doe');
    expect(confirm.disabled).toBe(true);
    await userEvent.type(name, ' family');
    await userEvent.click(confirm);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(deleteHousehold).toHaveBeenCalledTimes(1);
  });
});
