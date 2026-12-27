import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type {
  Bundle,
  DiagnosticReport,
  DocumentReference,
  Observation,
  Patient,
  SearchParameter,
} from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMeasurement, WEIGHT } from '../logs/measurements.ts';
import { DocumentsPage } from '../pages/documents/DocumentsPage.tsx';
import { LogsPage } from '../pages/logs/LogsPage.tsx';
import { renderMemberPage } from '../test-utils.tsx';

beforeAll(() => {
  for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
    indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
  }
});

const meta = { source: sourceUri('epic', 'https://fhir.example.org/R4') };

async function setup(page: ReactElement) {
  const medplum = new MockClient();
  const jane = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'] }],
  });
  const subject = { reference: `Patient/${jane.id}` };
  for (const [description, start] of [
    ['Plan 2020', '2020-06-01'],
    ['Plan 2024', '2024-06-01'],
    ['Undated plan', undefined],
  ] as const) {
    await medplum.createResource<DocumentReference>({
      resourceType: 'DocumentReference',
      status: 'current',
      subject,
      description,
      content: [{ attachment: { url: 'Binary/x', contentType: 'application/pdf' } }],
      ...(start ? { context: { period: { start } } } : {}),
    });
  }
  for (const [value, date] of [
    [120, '2020-02-01'],
    [162, '2024-02-01'],
  ] as const) {
    const result = await medplum.createResource<Observation>({
      resourceType: 'Observation',
      meta,
      status: 'final',
      category: [
        {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/observation-category',
              code: 'laboratory',
            },
          ],
        },
      ],
      code: { text: 'LDL' },
      subject,
      effectiveDateTime: date,
      valueQuantity: { value, unit: 'mg/dL' },
    });
    await medplum.createResource<DiagnosticReport>({
      resourceType: 'DiagnosticReport',
      meta,
      status: 'final',
      category: [{ text: 'Lab' }],
      code: { text: `Lipids ${date.slice(0, 4)}` },
      subject,
      effectiveDateTime: date,
      result: [{ reference: `Observation/${result.id}` }],
    });
    await medplum.createResource(
      buildMeasurement(WEIGHT, jane, {
        value,
        unit: '[lb_av]',
        effective: `${date}T12:00:00Z`,
      }),
    );
  }
  renderMemberPage(page, { medplum, memberId: jane.id });
  await screen.findByRole('textbox', { name: 'Filter by date' });
  return userEvent.setup();
}

async function choose(user: UserEvent, from: string, to: string) {
  if (!screen.queryByRole('textbox', { name: 'From' })) {
    await user.click(screen.getByRole('textbox', { name: 'Filter by date' }));
    await user.click(await screen.findByRole('option', { name: 'Choose dates' }));
  }
  for (const [name, date] of [
    ['From', from],
    ['To', to],
  ] as const) {
    const input = screen.getByRole('textbox', { name });
    await user.clear(input);
    if (date) {
      await user.type(input, date);
    }
    await user.tab();
  }
}

describe('the date filter', () => {
  it('narrows documents, along with the search', async () => {
    const user = await setup(<DocumentsPage />);
    const titles = () =>
      screen.queryAllByRole('button', { name: /^Open / }).map((b) => b.getAttribute('aria-label'));
    await screen.findByRole('button', { name: 'Open Undated plan' });
    expect(titles()).toHaveLength(5);

    await choose(user, '01/01/2024', '06/01/2024');
    await waitFor(() => {
      expect(titles()).toEqual(['Open Plan 2024', 'Open Lipids 2024']);
    });
    expect(screen.getByText('Hidden because there is no date: 1 document.')).toBeDefined();

    await user.type(screen.getByRole('textbox', { name: 'Search documents' }), 'plan 2020');
    expect(screen.getByText('No documents match "plan 2020" and these dates.')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Show all dates' }));
    expect(titles()).toEqual(['Open Plan 2020']);
    expect(screen.queryByRole('textbox', { name: 'From' })).toBeNull();
  }, 30_000);

  it('explains From after To, and shows everything meanwhile', async () => {
    const user = await setup(<DocumentsPage />);
    await screen.findByRole('button', { name: 'Open Plan 2020' });
    await choose(user, '06/01/2024', '01/01/2024');
    expect((await screen.findByRole('alert')).textContent).toMatch(/“From” is after “To”/);
    expect(screen.getByRole('button', { name: 'Open Plan 2020' })).toBeDefined();
  }, 30_000);

  it('narrows labs and logs together, but not one test over time', async () => {
    const user = await setup(<LogsPage />);
    await screen.findByRole('button', { name: /Lipids 2024/ });
    await screen.findByText('All entries');

    await choose(user, '', '12/31/2020');
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Lipids 2024/ })).toBeNull();
    });
    // The newest one left opens.
    expect(screen.getByRole('button', { name: /Lipids 2020/ }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(screen.getByText('Entries in these dates')).toBeDefined();
    expect(screen.getByText('1 entry in these dates')).toBeDefined();
    expect(screen.getByText('120.0 lb')).toBeDefined();
    expect(screen.queryByText('162.0 lb')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Time range' })).toBeNull();

    await user.click(screen.getByRole('button', { name: /LDL.*120/ }));
    const dialog = await screen.findByRole('dialog', { name: 'LDL' });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    expect(within(dialog).getByText(/This shows every date/)).toBeDefined();
  }, 30_000);

  it('searches logs by name along with labs, and keeps the search when dates are cleared', async () => {
    const user = await setup(<LogsPage />);
    await screen.findByRole('button', { name: /Lipids 2024/ });
    const search = screen.getByRole('textbox', { name: 'Search labs and logs' });
    await user.type(search, 'ldl');
    expect(screen.queryByRole('region', { name: 'Logs' })).toBeNull();
    await user.clear(search);
    await user.type(search, 'weight');
    expect(await screen.findByText('All entries')).toBeDefined();
    expect(screen.getByText('No lab results match "weight".')).toBeDefined();
    await choose(user, '01/01/2022', '12/31/2022');
    const [clear] = screen.getAllByRole('button', { name: 'Show all dates' });
    if (clear) {
      await user.click(clear);
    }
    expect((search as HTMLInputElement).value).toBe('weight');
  }, 30_000);

  it('says when no labs or logs match, with a way back', async () => {
    const user = await setup(<LogsPage />);
    await screen.findByText('All entries');
    await screen.findByRole('button', { name: /Lipids 2024/ });
    await choose(user, '01/01/2022', '12/31/2022');
    expect(await screen.findByText('No lab results match these dates.')).toBeDefined();
    expect(screen.getByText('No weight entries match these dates.')).toBeDefined();
    const [clear] = screen.getAllByRole('button', { name: 'Show all dates' });
    if (clear) {
      await user.click(clear);
    }
    expect(await screen.findByRole('button', { name: /Lipids 2020/ })).toBeDefined();
    expect(screen.getByText('All entries')).toBeDefined();
  }, 30_000);
});
