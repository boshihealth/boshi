import { MockClient } from '@medplum/mock';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils.tsx';
import { useLabs } from './useLabs.ts';

function Status({ id }: { id: string }) {
  return <p>{useLabs(id).status}</p>;
}

describe('coming back to a page', () => {
  it('shows what it showed last at once, even if the server is now out of reach', async () => {
    const medplum = new MockClient();
    const first = renderWithProviders(<Status id="p1" />, { medplum });
    expect(screen.getByText('loading')).toBeDefined();
    await screen.findByText('ready');
    first.unmount();

    const search = vi.spyOn(medplum, 'search').mockRejectedValue(new Error('offline'));
    const again = renderWithProviders(<Status id="p1" />, { medplum });
    expect(screen.getByText('ready')).toBeDefined();
    // It is still read again, and what was there stays when that fails.
    await vi.waitFor(() => {
      expect(search).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('ready')).toBeDefined();
    again.unmount();

    // Never someone else's.
    renderWithProviders(<Status id="p2" />, { medplum });
    expect(screen.queryByText('ready')).toBeNull();
  });
});
