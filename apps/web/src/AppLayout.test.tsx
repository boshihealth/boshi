import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppLayout } from './AppLayout.tsx';
import { renderWithProviders } from './test-utils.tsx';

describe('AppLayout', () => {
  it('offers the family member switcher on Home, but not on the pages in the cog menu', async () => {
    const home = renderWithProviders(<AppLayout />, { url: '/' });
    expect(
      await screen.findByRole('button', { name: /Change who you're looking at/ }),
    ).toBeDefined();
    home.unmount();
    for (const url of ['/settings', '/import-export', '/updates']) {
      const page = renderWithProviders(<AppLayout />, { url });
      expect(await screen.findByRole('button', { name: 'Settings and sign out' })).toBeDefined();
      expect(screen.queryByRole('button', { name: /Change who you're looking at/ })).toBeNull();
      page.unmount();
    }
  });
});
