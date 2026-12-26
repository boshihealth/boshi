import { REMINDER_TASK_CODE } from '@boshi/fhir-model';
import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type { Appointment, Bundle, Patient, SearchParameter, Task } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildAppointment } from '../home/appointments.ts';
import { buildReminder } from '../home/reminders.ts';
import { MembersProvider } from '../members/MembersContext.tsx';
import { renderWithProviders } from '../test-utils.tsx';
import { HomePage } from './HomePage.tsx';

const ann: Patient = {
  resourceType: 'Patient',
  id: 'ann',
  name: [{ given: ['Ann'], family: 'Doe' }],
};

async function setup(options?: ConstructorParameters<typeof MockClient>[0]) {
  const medplum = new MockClient(options ?? { profile: ann });
  const jane = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
    birthDate: '2018-04-30',
  });
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(10, 30, 0, 0);
  await medplum.createResource(
    buildAppointment(
      {
        patientId: jane.id,
        start: tomorrow,
        description: 'Pediatric checkup',
        provider: 'Dr. Elena Lin',
        place: 'Cedar Grove Pediatrics',
      },
      [],
    ),
  );
  await medplum.createResource(
    buildReminder({
      patientId: jane.id,
      description: 'Refill inhaler',
      due: '',
      repeats: '',
    }),
  );
  renderWithProviders(
    <MembersProvider>
      <HomePage />
    </MembersProvider>,
    { medplum },
  );
  await screen.findByText('Pediatric checkup');
  return { medplum, jane, user: userEvent.setup() };
}

describe('HomePage', () => {
  beforeAll(() => {
    // MockClient knows few search parameters; load them all so searches by code and date work.
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });

  it('greets the signed-in person and shows what is coming up across the family', async () => {
    await setup();
    expect(
      screen.getByRole('heading', { name: /^Good (morning|afternoon|evening), Ann$/ }),
    ).toBeDefined();
    expect(screen.queryByText('Which family member are you?')).toBeNull();
    expect(screen.getByText(/1 appointment and 1 reminder this week/)).toBeDefined();
    expect(screen.getByText('Tomorrow')).toBeDefined();
    expect(screen.getByText('Jane Doe · Dr. Elena Lin')).toBeDefined();
    expect(screen.getByText('Cedar Grove Pediatrics')).toBeDefined();
    expect(screen.getByText('Jane: Refill inhaler')).toBeDefined();
    const jane = await screen.findByRole('link', { name: /Jane Doe/ });
    expect(jane.getAttribute('href')).toMatch(/^\/members\/.+\/summary$/);
    expect(screen.getByRole('button', { name: /Add a family member/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /Log weight/ })).toBeDefined();
  });

  it('asks who the person is instead of using the name Medplum gave their login', async () => {
    await setup({
      profile: {
        resourceType: 'Practitioner',
        id: 'admin',
        name: [{ given: ['Medplum'], family: 'Admin' }],
      },
    });
    expect(
      screen.getByRole('heading', { name: /^Good (morning|afternoon|evening)$/ }),
    ).toBeDefined();
    expect(screen.getByText('Which family member are you?')).toBeDefined();
    expect(screen.getByRole('link', { name: /Choose yourself/ }).getAttribute('href')).toBe(
      '/settings',
    );
  });

  it('ticks a reminder off', async () => {
    const { medplum, user } = await setup();
    await user.click(screen.getByRole('checkbox', { name: 'Mark done: Jane: Refill inhaler' }));
    await waitFor(async () => {
      const [task] = await medplum.searchResources('Task', {
        code: `${REMINDER_TASK_CODE.system}|${REMINDER_TASK_CODE.code}`,
      });
      expect((task as Task).status).toBe('completed');
    });
    expect(await screen.findByText('Done today')).toBeDefined();
  });

  it('adds an appointment for the chosen member', async () => {
    const { medplum, jane, user } = await setup();
    await user.click(screen.getByRole('button', { name: /^Add appointment$/ }));
    await user.click(await screen.findByRole('radio', { name: 'Jane Doe' }));
    await user.type(screen.getByLabelText(/What it's for/), 'Dentist cleaning');
    await user.type(screen.getByLabelText('Where (optional)'), 'Smile Dental');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const appts = await medplum.searchResources('Appointment', {});
      const added = appts.find((a: Appointment) => a.description === 'Dentist cleaning');
      expect(added?.participant[0]?.actor?.reference).toBe(`Patient/${jane.id}`);
    });
    expect(await screen.findByText('Dentist cleaning')).toBeDefined();
  });

  it('adds a visit from a shortcut, asking who it was for', async () => {
    const { medplum, jane, user } = await setup();
    await user.click(screen.getByRole('button', { name: /Add visit/ }));
    expect(await screen.findByText('Who was the visit for?')).toBeDefined();
    await user.click(await screen.findByRole('radio', { name: 'Jane Doe' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add visit' });
    await user.type(within(dialog).getByLabelText(/Date of the visit/), '11/03/2026{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const [visit] = await medplum.searchResources(
        'Encounter',
        { patient: `Patient/${jane.id}` },
        { cache: 'no-cache' },
      );
      expect(visit?.type?.[0]?.text).toBe('Doctor visit');
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('asks why before removing an appointment, and keeps it', async () => {
    const { medplum, user } = await setup();
    await user.click(screen.getByRole('button', { name: /Pediatric checkup.*Change/ }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await user.click(await screen.findByRole('button', { name: 'It was added by mistake' }));
    await waitFor(async () => {
      const [appt] = await medplum.searchResources('Appointment', {}, { cache: 'no-cache' });
      expect(appt?.status).toBe('entered-in-error');
    });
    await waitFor(() => {
      expect(screen.queryByText('Pediatric checkup')).toBeNull();
    });
  });

  it('removes a reminder after asking', async () => {
    const { medplum, user } = await setup();
    await user.click(screen.getByText('Jane: Refill inhaler'));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/Remove "Refill inhaler"\?/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(async () => {
      const tasks = await medplum.searchResources('Task', {}, { cache: 'no-cache' });
      expect(tasks.find((t) => t.description === 'Refill inhaler')?.status).toBe('cancelled');
    });
  });

  it('lets optional fields stay empty and marks what is required', async () => {
    const { medplum, user } = await setup();
    await user.click(screen.getByRole('button', { name: /^Add reminder$/ }));
    // Wait for the dialog: it opens with a transition, slower on CI than here.
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText('Add what to remember, e.g. Refill inhaler.'),
    ).toBeDefined();
    // Who it is for is required too; the due date and repeats are optional.
    await user.click(within(dialog).getByRole('radio', { name: 'Jane Doe' }));
    await user.type(within(dialog).getByLabelText(/Remind me to/), 'Book flu shot');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const tasks = await medplum.searchResources('Task', {}, { cache: 'no-cache' });
      expect(tasks.some((t) => t.description === 'Book flu shot')).toBe(true);
    });
  });
});
