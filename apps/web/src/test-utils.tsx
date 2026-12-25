import { MantineProvider, mergeThemeOverrides } from '@mantine/core';
import type { MedplumClient } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { MedplumProvider } from '@medplum/react-hooks';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { MemberRoute } from './members/MemberRoute.tsx';
import { MembersProvider } from './members/MembersContext.tsx';
import { cssVariablesResolver, theme } from './theme.ts';

interface RenderOptions {
  /** Defaults to a fresh MockClient, which has sample data (e.g. the patient Homer Simpson). */
  medplum?: MedplumClient;
  /** The URL to start at, e.g. "/members/123". */
  url?: string;
  /** The route pattern the element is mounted on, e.g. "/members/:id", so useParams works. */
  path?: string;
}

/**
 * The app's theme, but menus and pickers stay visible once open. Mantine hides them when their
 * button seems to be out of view, and jsdom has no layout to tell, so tests failed at random.
 * Animations are off too (see test-setup.ts).
 */
const testTheme = mergeThemeOverrides(theme, {
  respectReducedMotion: true,
  components: { Popover: { defaultProps: { hideDetached: false } } },
});

/** Renders a page with the same providers the app uses, for tests. */
export function renderWithProviders(ui: ReactElement, options: RenderOptions = {}): RenderResult {
  const medplum = options.medplum ?? new MockClient();
  return render(
    <MemoryRouter initialEntries={[options.url ?? '/']}>
      <MedplumProvider medplum={medplum}>
        <MantineProvider theme={testTheme} cssVariablesResolver={cssVariablesResolver}>
          <Routes>
            <Route path={options.path ?? '*'} element={ui} />
          </Routes>
        </MantineProvider>
      </MedplumProvider>
    </MemoryRouter>,
  );
}

/**
 * Renders a member tab (e.g. the Summary) the way the app does: inside the household's member
 * list and the member route, at /members/<memberId>/page, so useCurrentMember() works.
 */
export function renderMemberPage(
  ui: ReactElement,
  options: { medplum?: MedplumClient; memberId: string },
): RenderResult {
  return renderWithProviders(
    <MembersProvider>
      <Routes>
        <Route path="/members/:id" element={<MemberRoute />}>
          <Route path="page" element={ui} />
        </Route>
      </Routes>
    </MembersProvider>,
    { medplum: options.medplum, url: `/members/${options.memberId}/page` },
  );
}

/** What Medplum answers when a stored file is read; give a status for an error page instead. */
export function fileResponse(blob: Blob, status = 200): Response {
  const response = new Response(null, { status });
  // jsdom's Blob isn't the one Response accepts, so hand it over as it is.
  response.blob = () => Promise.resolve(blob);
  return response;
}
