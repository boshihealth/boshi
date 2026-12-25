import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { licensesPlugin } from './build-tools/licenses.ts';

// Like the served app (Compose's `web` service), the dev server forwards Boshi's accounts service
// and connector (/api) and Medplum's API paths to their ports on this computer, so a browser needs only this
// one address: no extra tunnel and no CORS.
const accountsPort = process.env.BOSHI_ACCOUNTS_PORT ?? '8104';
const connectorPort = process.env.BOSHI_CONNECTOR_PORT ?? '8106';
const medplumPort = process.env.BOSHI_SERVER_PORT ?? '8103';
const medplum = { target: `http://127.0.0.1:${medplumPort}` };
const proxy = {
  // First match wins, so the connector comes before the rest of /api.
  '/api/connector': { target: `http://127.0.0.1:${connectorPort}` },
  '/api': { target: `http://127.0.0.1:${accountsPort}` },
  '^/(fhir|auth|oauth2|admin|storage|keyvalue)/': medplum,
  '/.well-known/': medplum,
  '/healthcheck': medplum,
  '/ws/': { ...medplum, ws: true },
};

// Boshi's own licence and notice head the third-party licences file (licenses.txt).
const repoFile = (name: string) => fileURLToPath(new URL(`../../${name}`, import.meta.url));

export default defineConfig({
  plugins: [react(), licensesPlugin({ ownFiles: [repoFile('NOTICE'), repoFile('LICENSE')] })],
  server: {
    // This computer only, like the rest of the stack. Reach it through an SSH tunnel.
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy,
  },
  preview: { proxy },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
  },
});
