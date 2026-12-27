import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppLayout } from './AppLayout.tsx';
import { renderWithProviders } from './test-utils.tsx';

describe('AppLayout', () => {
  it('offers the family member switcher on Home, but not on Settings', async () => {
    const home = renderWithProviders(<AppLayout />, { url: '/' });
    expect(
      await screen.findByRole('button', { name: /Change who you're looking at/ }),
    ).toBeDefined();
    home.unmount();
    renderWithProviders(<AppLayout />, { url: '/settings' });
    expect(await screen.findByRole('button', { name: 'Settings and sign out' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Change who you're looking at/ })).toBeNull();
  });
});
