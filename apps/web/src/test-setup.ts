import { cleanup } from '@testing-library/react';
import { afterAll, afterEach } from 'vitest';

// Browser APIs Mantine uses that jsdom does not provide.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    // Animations off (with the test theme's respectReducedMotion): their timers could go off after
    // a test file had finished, which fails the whole run.
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

class ResizeObserverStub {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
}
window.ResizeObserver = ResizeObserverStub;
// Mantine's Select scrolls to the chosen option when it opens.
Element.prototype.scrollIntoView = () => undefined;

afterEach(() => {
  cleanup();
});

// Closing a pop-up tidies the browser history a moment later (back-closes.ts). Let that finish
// before the page is taken away, or it fails the whole run.
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
});
