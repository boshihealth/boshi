import { MantineProvider } from '@mantine/core';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Drawer, Modal } from './Popup.tsx';

type Open = 'details' | 'form' | 'stuck' | 'both' | undefined;

/** A page whose details open an edit form in their place, as the Summary's do. */
function Page() {
  const [open, setOpen] = useState<Open>();
  const show = (next: Open) => () => {
    setOpen(next);
  };
  return (
    <>
      <p>the list</p>
      <button onClick={show('details')}>open</button>
      <button onClick={show('stuck')}>open busy</button>
      <button onClick={show('both')}>open two</button>
      {(open === 'details' || open === 'both') && (
        <Drawer opened onClose={show(undefined)} title="Details">
          <button onClick={show('form')}>edit</button>
          <button onClick={show(undefined)}>done</button>
          <Link to="/elsewhere">away</Link>
        </Drawer>
      )}
      <Modal opened={open === 'form'} onClose={show(undefined)} title="Form">
        form
      </Modal>
      {open === 'stuck' && (
        <Modal opened onClose={() => undefined} title="Saving">
          busy
        </Modal>
      )}
      {open === 'both' && (
        <Modal opened onClose={show('details')} title="On top">
          top
        </Modal>
      )}
    </>
  );
}

function Path() {
  return <output>{useLocation().pathname}</output>;
}

/** Gives the browser time to finish going back or forward. */
const settled = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

async function back() {
  window.history.back();
  await settled();
}

async function press(name: string) {
  const button = screen.queryByRole('button', { name }) ?? screen.getByRole('link', { name });
  act(() => {
    button.click();
  });
  await settled();
}

const path = () => screen.getByRole('status').textContent;
const dialogs = () => screen.queryAllByRole('dialog').map((d) => d.textContent);

describe('Popup', () => {
  beforeEach(async () => {
    window.history.pushState(null, '', '/before');
    window.history.pushState(null, '', '/list');
    render(
      <BrowserRouter>
        <MantineProvider env="test">
          <Path />
          <Routes>
            <Route path="/list" element={<Page />} />
            <Route path="*" element={<p>another page</p>} />
          </Routes>
        </MantineProvider>
      </BrowserRouter>,
    );
    await settled();
  });
  afterEach(async () => {
    cleanup();
    await settled();
  });

  it('closes with Back, staying on the page; the next Back leaves it', async () => {
    await press('open');
    expect(dialogs()).toHaveLength(1);
    await back();
    expect(dialogs()).toHaveLength(0);
    expect(path()).toBe('/list');
    await back();
    expect(path()).toBe('/before');
  });

  it('leaves no extra step behind when closed another way', async () => {
    await press('open');
    await press('done');
    expect(dialogs()).toHaveLength(0);
    expect(path()).toBe('/list');
    await back();
    expect(path()).toBe('/before');
  });

  it('works when one pop-up takes the place of another', async () => {
    await press('open');
    await press('edit');
    expect(dialogs()).toEqual([expect.stringContaining('Form')]);
    await back();
    expect(dialogs()).toHaveLength(0);
    expect(path()).toBe('/list');
    await back();
    expect(path()).toBe('/before');
  });

  it('closes only the one on top, then the one beneath', async () => {
    await press('open two');
    expect(dialogs()).toHaveLength(2);
    await back();
    expect(dialogs()).toEqual([expect.stringContaining('Details')]);
    await back();
    expect(dialogs()).toHaveLength(0);
    expect(path()).toBe('/list');
  });

  it('stays open, and on the page, while it cannot be closed', async () => {
    await press('open busy');
    await back();
    await back();
    expect(dialogs()).toHaveLength(1);
    expect(path()).toBe('/list');
  });

  it('comes back to the page in one step after a link in a pop-up', async () => {
    await press('open');
    await press('away');
    expect(path()).toBe('/elsewhere');
    await back();
    await waitFor(() => {
      expect(path()).toBe('/list');
    });
    expect(dialogs()).toHaveLength(0);
    await back();
    expect(path()).toBe('/before');
  });
});
