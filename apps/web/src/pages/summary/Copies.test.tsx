import { sourceUri } from '@boshi/fhir-model';
import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type { Bundle, Patient, SearchParameter } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { renderMemberPage } from '../../test-utils.tsx';
import { SummaryPage } from './SummaryPage.tsx';

const FAMILY = sourceUri('manual');
const EPIC = sourceUri('epic', 'https://fhir.example.org/R4');
const OTHER = sourceUri('epic', 'https://other.example.org/R4');

/** Jane's summary, with a penicillin allergy from each source, and what each says happens. */
async function setup(reactions: Record<string, string>) {
  const medplum = new MockClient();
  const jane = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
  });
  for (const [source, text] of Object.entries(reactions)) {
    await medplum.createResource({
      resourceType: 'AllergyIntolerance',
      patient: { reference: `Patient/${jane.id}` },
      code: { text: 'Penicillin' },
      reaction: [{ manifestation: [{ text }] }],
      meta: { source },
    });
  }
  renderMemberPage(<SummaryPage />, { medplum, memberId: jane.id });
  const allergies = within(await screen.findByRole('region', { name: 'Allergies' }));
  const rows = () => allergies.queryAllByRole('button', { name: 'Penicillin, details' });
  return { allergies, rows, user: userEvent.setup() };
}

const dialogs = () => screen.queryAllByRole('dialog', { hidden: true });

const dialogsLeft = (n: number) =>
  waitFor(() => {
    expect(dialogs()).toHaveLength(n);
  });

const rowsLeft = (rows: () => HTMLElement[], n: number) =>
  waitFor(() => {
    expect(rows()).toHaveLength(n);
  });

const first = (rows: () => HTMLElement[]): HTMLElement => {
  const [row] = rows();
  if (!row) {
    throw new Error('no row');
  }
  return row;
};

describe('the same record from two sources', () => {
  beforeAll(() => {
    // MockClient knows few search parameters; load them all so searches by patient work.
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });

  it('is one entry, with what each source says one tap away', async () => {
    const { rows, user } = await setup({ [FAMILY]: 'Hives', [EPIC]: 'Rash' });
    expect(rows()).toHaveLength(1);
    expect(first(rows).textContent).toMatch(/· also (reported by Epic|added by your family)/);

    await user.click(first(rows));
    const sheet = await screen.findByRole('dialog');
    expect(sheet.textContent).toContain('Hives');
    expect(sheet.textContent).toContain('Rash');
    await user.click(within(sheet).getByRole('button', { name: /^(From Epic|Added by)/ }));
    await dialogsLeft(2);
    // Back leaves the copy, then the entry.
    window.history.back();
    await dialogsLeft(1);
    window.history.back();
    await dialogsLeft(0);
  }, 20_000);

  it('is listed separately once told it is not the same, until matched again', async () => {
    const { rows, user } = await setup({ [FAMILY]: 'Hives', [EPIC]: 'Rash' });
    await user.click(first(rows));
    await user.click(await screen.findByRole('button', { name: 'Not the same' }));
    await dialogsLeft(0);
    await rowsLeft(rows, 2);

    // Only the one that was set apart offers to match again.
    for (const row of rows()) {
      await user.click(row);
      await dialogsLeft(1);
      const again = screen.queryByRole('button', { name: 'Match it again' });
      if (again) {
        await user.click(again);
        break;
      }
      window.history.back();
      await dialogsLeft(0);
    }
    await dialogsLeft(0);
    await rowsLeft(rows, 1);
  }, 20_000);

  it('is hidden and shown again as a whole', async () => {
    const { allergies, rows, user } = await setup({ [EPIC]: 'Rash', [OTHER]: 'Hives' });
    await user.click(first(rows));
    await user.click(await screen.findByRole('button', { name: 'Hide from summary' }));
    expect(screen.getByText(/whichever source it came from/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Hide' }));
    await dialogsLeft(0);
    await rowsLeft(rows, 0);

    await user.click(allergies.getByRole('button', { name: 'Hidden and past (1)' }));
    await user.click(first(rows));
    await user.click(await screen.findByRole('button', { name: 'Show in summary again' }));
    await dialogsLeft(0);
    await waitFor(() => {
      expect(allergies.queryByText(/Hidden and past/)).toBeNull();
    });
    expect(rows()).toHaveLength(1);
  }, 20_000);
});
