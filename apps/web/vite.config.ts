import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Boshi's accounts service (deploy/compose.yaml publishes it on this computer only). The dev
// server forwards /api to it, so the browser needs no extra tunnel and no CORS.
const accountsPort = process.env.BOSHI_ACCOUNTS_PORT ?? '8104';
const proxy = { '/api': { target: `http://127.0.0.1:${accountsPort}` } };

export default defineConfig({
  plugins: [react()],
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
