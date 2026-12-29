import '@fontsource/commissioner/400.css';
import '@fontsource/commissioner/600.css';
import '@fontsource/crimson-pro/600.css';
import '@fontsource/source-code-pro/500.css';
import '@mantine/core/styles.css';
import '@mantine/dates/styles.css';
import '@mantine/notifications/styles.css';
import './touch.css';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { MedplumClient } from '@medplum/core';
import { MedplumProvider } from '@medplum/react-hooks';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { clientFetch } from './client-fetch.ts';
import { cssVariablesResolver, theme } from './theme.ts';

const medplum = new MedplumClient({
  // The Medplum API, reached through the app's own address: Compose's `web` service and the dev
  // server both forward Medplum's paths to it. VITE_MEDPLUM_BASE_URL can point elsewhere.
  baseUrl: import.meta.env.VITE_MEDPLUM_BASE_URL ?? `${window.location.origin}/`,
  fetch: clientFetch(),
});

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing #root element');
}

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <MedplumProvider medplum={medplum}>
        <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver}>
          <Notifications position="top-center" />
          <App />
        </MantineProvider>
      </MedplumProvider>
    </BrowserRouter>
  </StrictMode>,
);
