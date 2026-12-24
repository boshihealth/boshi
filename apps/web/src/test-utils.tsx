import { MantineProvider } from '@mantine/core';
import type { MedplumClient } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { MedplumProvider } from '@medplum/react-hooks';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

interface RenderOptions {
  /** Defaults to a fresh MockClient, which has sample data (e.g. the patient Homer Simpson). */
  medplum?: MedplumClient;
  /** The URL to start at, e.g. "/members/123". */
  url?: string;
  /** The route pattern the element is mounted on, e.g. "/members/:id", so useParams works. */
  path?: string;
}

/** Renders a page with the same providers the app uses, for tests. */
export function renderWithProviders(ui: ReactElement, options: RenderOptions = {}): RenderResult {
  const medplum = options.medplum ?? new MockClient();
  return render(
    <MemoryRouter initialEntries={[options.url ?? '/']}>
      <MedplumProvider medplum={medplum}>
        <MantineProvider>
          <Routes>
            <Route path={options.path ?? '*'} element={ui} />
          </Routes>
        </MantineProvider>
      </MedplumProvider>
    </MemoryRouter>,
  );
}
