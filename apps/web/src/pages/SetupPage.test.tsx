import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils.tsx';
import { SetupPage } from './SetupPage.tsx';

const credentials = { email: 'parent@example.org', password: 'a long password' };

function stubLoginCheck(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SetupPage', () => {
  it("blocks setup while Medplum's default login works", async () => {
    stubLoginCheck(200, { login: 'l1', code: 'c1' });
    renderWithProviders(<SetupPage credentials={credentials} onDone={() => undefined} />);
    expect(await screen.findByText('Secure your server first')).toBeDefined();
    expect(screen.queryByLabelText('What should we call your household?')).toBeNull();
  });

  it('walks through household, family and usage data to the summary', async () => {
    stubLoginCheck(400, { resourceType: 'OperationOutcome' });
    renderWithProviders(<SetupPage credentials={credentials} onDone={() => undefined} />);
    await userEvent.type(
      screen.getByLabelText('What should we call your household?'),
      'Doe Family',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.type(screen.getByLabelText(/First name/), 'Jane');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));

    const toggle = screen.getByRole('switch', { name: /Send anonymous usage data/ });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Health information of any kind')).toBeDefined();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(screen.getByText(/Anonymous usage data/).textContent).toContain('off');
    expect(screen.getByText(/invite the other parent from Settings → People/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Create household' })).toBeDefined();
    expect(screen.queryByText('Secure your server first')).toBeNull();
  });
});
