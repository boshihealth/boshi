import type { Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayout } from '../AppLayout.tsx';
import { memberDisplayName } from '../household.ts';
import { renderWithProviders } from '../test-utils.tsx';
import { MemberRoute, useCurrentMember } from './MemberRoute.tsx';

const JANE: Patient = {
  resourceType: 'Patient',
  id: 'jane',
  name: [{ given: ['Jane'], family: 'Doe' }],
};

const LogsStandIn = () => <p>Logs of {memberDisplayName(useCurrentMember())}</p>;

/** The app's frame, with a family list that arrives only when the test says so. */
function renderSlowly() {
  const medplum = new MockClient();
  let arrive: (members: Patient[]) => void = () => undefined;
  const answer = new Promise<Patient[]>((resolve) => {
    arrive = resolve;
  });
  vi.spyOn(medplum, 'searchResources').mockReturnValue(
    answer as unknown as ReturnType<typeof medplum.searchResources>,
  );
  renderWithProviders(
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<p>This is Home</p>} />
        <Route path="members/:id" element={<MemberRoute />}>
          <Route path="logs" element={<LogsStandIn />} />
        </Route>
      </Route>
    </Routes>,
    { medplum },
  );
  return arrive;
}

const openLogs = () => {
  const [link] = screen.getAllByRole('link', { name: 'Labs & Logs', hidden: true });
  if (!link) {
    throw new Error('No Labs & Logs tab');
  }
  fireEvent.click(link);
};

describe('MemberRoute', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('opens a tab tapped before the family has loaded', async () => {
    const arrive = renderSlowly();
    expect(screen.getByText('This is Home')).toBeDefined();
    openLogs();
    expect(screen.queryByText('This is Home')).toBeNull();
    arrive([JANE]);
    expect(await screen.findByText('Logs of Jane Doe')).toBeDefined();
  });

  it('goes back to Home if there turns out to be no one', async () => {
    const arrive = renderSlowly();
    openLogs();
    arrive([]);
    expect(await screen.findByText('This is Home')).toBeDefined();
  });
});
