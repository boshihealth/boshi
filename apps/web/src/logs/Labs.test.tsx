import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type {
  Bundle,
  DiagnosticReport,
  Observation,
  Patient,
  SearchParameter,
} from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DocumentsPage } from '../pages/documents/DocumentsPage.tsx';
import { LogsPage } from '../pages/logs/LogsPage.tsx';
import { renderMemberPage } from '../test-utils.tsx';

beforeAll(() => {
  for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
    indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
  }
});

const meta = { source: sourceUri('epic', 'https://fhir.example.org/R4') };

/** Jane has two cholesterol reports, a scan with a file, and Kenji has a result of his own. */
async function setup(page: ReactElement) {
  const medplum = new MockClient();
  const person = (given: string) =>
    medplum.createResource<Patient>({ resourceType: 'Patient', name: [{ given: [given] }] });
  const jane = await person('Jane');
  const kenji = await person('Kenji');
  const result = (who: Patient, name: string, value: number, date: string, flag?: string) =>
    medplum.createResource<Observation>({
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
      code: { text: name },
      subject: { reference: `Patient/${who.id ?? ''}` },
      effectiveDateTime: date,
      valueQuantity: { value, unit: 'mg/dL' },
      ...(flag ? { interpretation: [{ coding: [{ code: flag }] }] } : {}),
    });
  const report = (extra: Partial<DiagnosticReport> & Pick<DiagnosticReport, 'code'>) =>
    medplum.createResource<DiagnosticReport>({
      resourceType: 'DiagnosticReport',
      meta,
      status: 'final',
      category: [{ text: 'Lab' }],
      subject: { reference: `Patient/${jane.id}` },
      ...extra,
    });
  const refs = (...all: Observation[]) =>
    all.map((o) => ({ reference: `Observation/${o.id ?? ''}` }));

  await report({
    code: { text: 'Lipid panel 2023' },
    effectiveDateTime: '2023-02-01T12:00:00Z',
    result: refs(await result(jane, 'LDL', 120, '2023-02-01T12:00:00Z')),
  });
  await report({
    code: { text: 'Lipid panel 2025' },
    effectiveDateTime: '2025-02-01T12:00:00Z',
    performer: [{ display: 'City Lab' }],
    result: refs(
      await result(jane, 'LDL', 162, '2025-02-01T12:00:00Z', 'H'),
      await result(jane, 'HDL', 55, '2025-02-01T12:00:00Z'),
    ),
  });
  await report({
    code: { text: 'Chest X-ray' },
    category: [{ text: 'Imaging' }],
    effectiveDateTime: '2024-02-01T12:00:00Z',
    presentedForm: [{ data: btoa('Clear lungs.'), contentType: 'text/plain' }],
  });
  await result(kenji, 'Iron', 80, '2025-02-01T12:00:00Z');
  renderMemberPage(page, { medplum, memberId: jane.id });
  return { medplum, user: userEvent.setup() };
}

describe('Labs on Labs & Logs', () => {
  it('opens the newest report and shows only this member', async () => {
    await setup(<LogsPage />);
    const newest = await screen.findByRole('button', { name: /Lipid panel 2025/ });
    expect(newest.getAttribute('aria-expanded')).toBe('true');
    expect(newest.textContent).toContain('2 results, 1 flagged by the lab · City Lab');
    expect(screen.getByText('162 mg/dL')).toBeDefined();
    expect(
      screen.getByRole('button', { name: /Lipid panel 2023/ }).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(screen.queryByText('Iron')).toBeNull();
    // Weight is still below.
    expect(await screen.findByText(/No weight logged yet/)).toBeDefined();
  }, 20_000);

  it('shows one test over time', async () => {
    const { user } = await setup(<LogsPage />);
    await user.click(await screen.findByRole('button', { name: /LDL.*162/ }));
    const dialog = await screen.findByRole('dialog', { name: 'LDL' });
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining('162 mg/dLHighFeb 1, 2025'),
      expect.stringContaining('120 mg/dLFeb 1, 2023'),
    ]);
  }, 20_000);

  it('finds a test', async () => {
    const { user } = await setup(<LogsPage />);
    await user.type(await screen.findByRole('textbox', { name: 'Search labs and logs' }), 'hdl');
    await waitFor(() => {
      expect(screen.queryByText('162 mg/dL')).toBeNull();
    });
    expect(screen.getByText('55 mg/dL')).toBeDefined();
    await user.clear(screen.getByRole('textbox', { name: 'Search labs and logs' }));
    await user.type(screen.getByRole('textbox', { name: 'Search labs and logs' }), 'nothing');
    expect(await screen.findByText('No lab results match "nothing".')).toBeDefined();
  }, 20_000);

  it('says so when they cannot be loaded, and still shows the logs', async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with `this` below
    const read = MockClient.prototype.searchResourcePages;
    const spy = vi.spyOn(MockClient.prototype, 'searchResourcePages').mockImplementation(function (
      this: MockClient,
      type,
      ...rest
    ) {
      if (type === 'DiagnosticReport') {
        throw new Error('offline');
      }
      return read.call(this, type, ...rest);
    });
    try {
      await setup(<LogsPage />);
      expect(await screen.findByText(/couldn't load the lab results/)).toBeDefined();
      expect(await screen.findByText(/No weight logged yet/)).toBeDefined();
    } finally {
      spy.mockRestore();
    }
  }, 20_000);
});

describe('Test reports on Documents', () => {
  it('lists them by kind, with the results of one without a file', async () => {
    const { user } = await setup(<DocumentsPage />);
    const list = await screen.findByRole('list', { name: 'Documents, newest first' });
    expect(within(list).getAllByText('Lab report')).toHaveLength(2);
    expect(within(list).getByText('Imaging report')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Open Lipid panel 2025' }));
    const dialog = await screen.findByRole('dialog', { name: 'Lipid panel 2025' });
    expect(within(dialog).getByText('162 mg/dL')).toBeDefined();
    expect(within(dialog).queryByRole('button', { name: /Edit|Remove/ })).toBeNull();
  }, 20_000);

  it('opens the file of one that has it', async () => {
    // jsdom has no file links.
    URL.createObjectURL = vi.fn(() => 'blob:report');
    URL.revokeObjectURL = vi.fn();
    const { user } = await setup(<DocumentsPage />);
    await user.click(await screen.findByRole('button', { name: 'Open Chest X-ray' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chest X-ray' });
    expect(await within(dialog).findByText('Clear lungs.')).toBeDefined();
    expect(within(dialog).queryByRole('button', { name: /Edit|Remove/ })).toBeNull();
  }, 20_000);
});
