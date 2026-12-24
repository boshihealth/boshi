import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../test-utils.tsx';
import { HomePage } from './HomePage.tsx';

describe('HomePage', () => {
  it("lists the household's members, each linking to their record", async () => {
    // MockClient comes with sample data, including the patient Homer Simpson.
    renderWithProviders(<HomePage />);
    const homer = await screen.findByText('Homer Simpson');
    expect(homer.closest('a')?.getAttribute('href')).toMatch(/^\/members\/.+/);
    expect(screen.getByRole('button', { name: 'Add a family member' })).toBeDefined();
  });
});
