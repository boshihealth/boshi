import { useEffect, useRef } from 'react';

/*
 * The browser's (or phone's) Back closes an open pop-up instead of leaving the page.
 *
 * While any pop-up is open, the browser's history has one extra step for the same page. Back takes
 * that step away, which closes the pop-up on top; closing it another way takes the step back too.
 * One step serves however many are open, so swapping one pop-up for another (details for its edit
 * form) needs no history change. The step keeps the router's own state, so the router sees the
 * same page throughout.
 */

const MARK = 'boshiPopup';

/** Open pop-ups, the top one last. */
const open: { close: () => void }[] = [];
/** Between asking the browser to go back and it having done so. */
let leaving = false;
let timer: ReturnType<typeof setTimeout> | undefined;

const state = () => window.history.state as Record<string, unknown> | null;
const onStep = () => state()?.[MARK] === true;

/** Makes the history match what is open, once everything opening and closing now has settled. */
function settle() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (leaving) {
      return;
    }
    if (open.length > 0 && !onStep()) {
      window.history.pushState({ ...state(), [MARK]: true }, '');
    } else if (open.length === 0 && onStep()) {
      // Also when a link in a pop-up led away and Back returned here, with nothing open any more.
      leaving = true;
      window.history.back();
    }
  }, 0);
}

window.addEventListener('popstate', () => {
  if (leaving) {
    leaving = false;
  } else if (!onStep()) {
    open.at(-1)?.close();
  }
  // Puts the step back if a pop-up is still open: one beneath, or one that is busy saving.
  settle();
});

/** Whether any pop-up is open. */
export const isPopupOpen = (): boolean => open.length > 0;

/** Makes Back close a pop-up while it is open. */
export function useBackCloses(opened: boolean, onClose: () => void): void {
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  useEffect(() => {
    if (!opened) {
      return undefined;
    }
    const popup = {
      close: () => {
        latest.current();
      },
    };
    open.push(popup);
    settle();
    return () => {
      open.splice(open.indexOf(popup), 1);
      settle();
    };
  }, [opened]);
}
