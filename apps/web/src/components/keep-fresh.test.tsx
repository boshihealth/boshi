import { MantineProvider } from '@mantine/core';
import { MockClient } from '@medplum/mock';
import { MedplumProvider } from '@medplum/react-hooks';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFreshKey, useKeepFresh } from './keep-fresh.ts';
import { Modal } from './Popup.tsx';

function Screen({ popup }: { popup: boolean }) {
  useKeepFresh();
  return (
    <>
      <output>{useFreshKey()}</output>
      <Modal opened={popup} onClose={() => undefined} title="Editing" />
    </>
  );
}

function setup(popup = false) {
  const medplum = new MockClient();
  const search = vi.spyOn(medplum, 'search').mockResolvedValue({
    resourceType: 'Bundle',
    type: 'searchset',
  } as never);
  render(
    <MedplumProvider medplum={medplum}>
      <MantineProvider env="test">
        <Screen popup={popup} />
      </MantineProvider>
    </MedplumProvider>,
  );
  const key = () => Number(screen.getByRole('status', { hidden: true }).textContent);
  return { search, key, start: key() };
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const comeBack = async () => {
  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('visibilitychange'));
  await wait(10);
};

describe('useKeepFresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads again once on coming back, and every minute in view', async () => {
    const { key, start } = setup();
    await wait(10_000);
    expect(key()).toBe(start);
    await comeBack();
    expect(key()).toBe(start + 1);
    await wait(60_000);
    expect(key()).toBe(start + 2);
  });

  it('leaves the screen as it is when the server is out of reach', async () => {
    const { key, start, search } = setup();
    search.mockRejectedValue(new Error('offline'));
    await wait(10_000);
    await comeBack();
    expect(search).toHaveBeenCalled();
    expect(key()).toBe(start);
  });

  it('waits while a pop-up is open, so nothing changes under an edit', async () => {
    const { key, start } = setup(true);
    await wait(130_000);
    await comeBack();
    expect(key()).toBe(start);
  });

  it('does nothing while out of view', async () => {
    const { key, start, search } = setup();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await wait(130_000);
    expect(search).not.toHaveBeenCalled();
    expect(key()).toBe(start);
  });
});
