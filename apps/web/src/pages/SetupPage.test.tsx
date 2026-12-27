import { MockClient } from '@medplum/mock';
import { screen, waitFor } from '@testing-library/react';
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
    expect(screen.queryByLabelText(/What should we call your household/)).toBeNull();
  });

  it('walks through household, family and usage data to the summary', async () => {
    stubLoginCheck(400, { resourceType: 'OperationOutcome' });
    renderWithProviders(<SetupPage credentials={credentials} onDone={() => undefined} />);
    await userEvent.type(screen.getByLabelText(/What should we call your household/), 'Doe Family');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.type(screen.getByLabelText(/First name/), 'Jane');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));

    const toggle = screen.getByRole('switch', { name: /Send anonymous usage data/ });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    // The details stay closed until someone wants them.
    expect(screen.queryByText('Health information of any kind')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'What is never sent' }));
    expect(await screen.findByText('Health information of any kind')).toBeDefined();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(screen.getByText(/Anonymous usage data/).textContent).toContain('off');
    expect(screen.getByText(/invite the other parent from Settings → People/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Create household' })).toBeDefined();
    expect(screen.queryByText('Secure your server first')).toBeNull();
  });

  it('starts the family with "You", filled in from the signed-in login', async () => {
    stubLoginCheck(400, { resourceType: 'OperationOutcome' });
    const medplum = new MockClient();
    vi.spyOn(medplum, 'get').mockResolvedValue({ user: { resourceType: 'User', id: 'u1' } });
    vi.spyOn(medplum, 'readResource').mockResolvedValue({
      resourceType: 'User',
      id: 'u1',
      firstName: 'Jane',
      lastName: 'Doe',
    } as never);
    renderWithProviders(<SetupPage credentials={credentials} onDone={() => undefined} />, {
      medplum,
    });
    await userEvent.type(screen.getByLabelText(/What should we call your household/), 'Doe Family');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('You')).toBeDefined();
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>(/First name/).value).toBe('Jane');
    });
    // You can't remove yourself; other members can be removed.
    expect(screen.queryByRole('button', { name: /Remove family member/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add a family member' }));
    expect(screen.getByRole('button', { name: 'Remove family member 2' })).toBeDefined();
  });
});
