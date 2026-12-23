import { MantineProvider } from '@mantine/core';
import { MockClient } from '@medplum/mock';
import { MedplumProvider } from '@medplum/react-hooks';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HomePage } from './HomePage.tsx';

describe('HomePage', () => {
  it("lists the household's members", async () => {
    // MockClient comes with sample data, including the patient Homer Simpson.
    const medplum = new MockClient();
    render(
      <MedplumProvider medplum={medplum}>
        <MantineProvider>
          <HomePage />
        </MantineProvider>
      </MedplumProvider>,
    );
    expect(await screen.findByText('Homer Simpson')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Add a family member' })).toBeDefined();
  });
});
