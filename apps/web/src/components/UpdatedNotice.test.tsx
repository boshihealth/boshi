import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils.tsx';
import { UpdatedNotice } from './UpdatedNotice.tsx';

const page = (script: string) =>
  `<html><head><script type="module" crossorigin src="${script}"></script></head><body><div id="root"></div></body></html>`;

let script: HTMLScriptElement;

beforeEach(() => {
  script = document.createElement('script');
  script.type = 'module';
  script.setAttribute('src', '/assets/index-old.js');
  document.head.append(script);
});
afterEach(() => {
  script.remove();
  vi.unstubAllGlobals();
});

async function show(response: Response) {
  const fetched = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetched);
  renderWithProviders(<UpdatedNotice />);
  await waitFor(() => {
    expect(fetched).toHaveBeenCalledWith('/', { cache: 'no-store' });
  });
}

describe('UpdatedNotice', () => {
  it('offers to reload when the server has a newer app than this page', async () => {
    await show(new Response(page('/assets/index-new.js')));
    expect(await screen.findByText(/Boshi was updated/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeDefined();
  });

  it.each([
    ['the same app', () => new Response(page('/assets/index-old.js'))],
    ['an error page', () => new Response('<h1>Bad gateway</h1>', { status: 502 })],
    ['another page', () => new Response('<h1>Sign in to the Wi-Fi</h1>')],
  ])('says nothing for %s', async (_, response) => {
    await show(response());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/Boshi was updated/)).toBeNull();
  });
});
