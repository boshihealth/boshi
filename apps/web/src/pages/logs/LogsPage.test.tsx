import { indexSearchParameterBundle } from '@medplum/core';
import { readJson, SEARCH_PARAMETER_BUNDLE_FILES } from '@medplum/definitions';
import type { Bundle, Observation, Patient, SearchParameter } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildMeasurement, measurementSearch, WEIGHT } from '../../logs/measurements.ts';
import { renderMemberPage } from '../../test-utils.tsx';
import { LogsPage } from './LogsPage.tsx';

async function setup(weights: [number, string][] = []) {
  const medplum = new MockClient();
  const jane = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    name: [{ given: ['Jane'], family: 'Doe' }],
  });
  for (const [value, effective] of weights) {
    await medplum.createResource(
      buildMeasurement(WEIGHT, jane, { value, unit: '[lb_av]', effective }),
    );
  }
  renderMemberPage(<LogsPage />, { medplum, memberId: jane.id });
  await screen.findByRole('heading', { name: 'Labs & Logs' });
  return { medplum, jane, user: userEvent.setup() };
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();

describe('LogsPage', () => {
  beforeAll(() => {
    for (const file of SEARCH_PARAMETER_BUNDLE_FILES) {
      indexSearchParameterBundle(readJson(file) as Bundle<SearchParameter>);
    }
  });
  beforeEach(() => {
    localStorage.clear();
  });

  it('invites the first entry when nothing is logged', async () => {
    await setup();
    expect(await screen.findByText(/No weight logged yet/)).toBeDefined();
  });

  it('shows the latest weight, the change and every entry', async () => {
    await setup([
      [137, daysAgo(20)],
      [136.4, daysAgo(1)],
    ]);
    expect(await screen.findByText('136.4')).toBeDefined();
    expect(screen.getByText('−0.6 lb over the last 30 days')).toBeDefined();
    expect(screen.getByText('137.0 lb')).toBeDefined();
    // Switching to kilograms converts every value and is remembered.
    await userEvent.setup().click(screen.getByRole('radio', { name: 'kg' }));
    expect(await screen.findByText('61.9')).toBeDefined();
    expect(localStorage.getItem('boshi.unit.weight')).toBe('kg');
  });

  it('logs a weight for this member', async () => {
    const { medplum, jane, user } = await setup();
    await user.click(screen.getByRole('button', { name: /Log data/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Weight' }));
    await user.type(await screen.findByRole('textbox', { name: /Weight/ }), '52.5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const [obs] = await medplum.searchResources(
        'Observation',
        measurementSearch(WEIGHT, jane.id),
      );
      expect(obs?.valueQuantity).toMatchObject({ value: 52.5, code: '[lb_av]' });
    });
    expect(await screen.findByText('52.5 lb')).toBeDefined();
  });

  it('removes an entry by marking it entered in error', async () => {
    const { medplum, jane, user } = await setup([[140, daysAgo(2)]]);
    await user.click(await screen.findByRole('button', { name: /Options for 140.0 lb/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove entry' }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(async () => {
      const [obs] = await medplum.searchResources(
        'Observation',
        measurementSearch(WEIGHT, jane.id),
      );
      expect((obs as Observation).status).toBe('entered-in-error');
    });
    expect(await screen.findByText(/No weight logged yet/)).toBeDefined();
  });

  it('edits an entry in place', async () => {
    const { medplum, jane, user } = await setup([[140, daysAgo(2)]]);
    await user.click(await screen.findByRole('button', { name: /Options for 140.0 lb/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit entry' }));
    const input = await screen.findByRole('textbox', { name: /Weight/ });
    expect((input as HTMLInputElement).value).toBe('140');
    await user.clear(input);
    await user.type(input, '41.5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const all = await medplum.searchResources('Observation', measurementSearch(WEIGHT, jane.id));
      expect(all).toHaveLength(1);
      expect(all[0]?.valueQuantity?.value).toBe(41.5);
    });
    expect(await screen.findByText('41.5 lb')).toBeDefined();
  });
});
