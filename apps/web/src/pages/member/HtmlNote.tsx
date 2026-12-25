import { Stack, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { FramedNote } from '../../member/html-note.ts';

/**
 * A portal's note as the portal made it: its own layout and pictures. The frame's sandbox lets
 * nothing in it run. `allow-same-origin` is only there so Boshi can measure the note and make the
 * frame as tall as it is; never add `allow-scripts` to it, as together they undo the sandbox.
 * The two popup permissions let a tapped link open in a normal tab of its own.
 */
export function HtmlNote({ note, title }: { note: FramedNote; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(240);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    const el = frame.current;
    if (!el) {
      return;
    }
    const measure = () => {
      const root = el.contentDocument?.documentElement;
      if (root) {
        // Room for a sideways scroll bar under a wide table.
        setHeight(Math.ceil(root.getBoundingClientRect().height) + 24);
      }
    };
    measure();
    // Turning the phone changes how the text wraps. Only the width counts: measuring again after
    // each change of height would never end for a note that fills whatever room it gets.
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        measure();
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [loads]);

  return (
    <Stack gap="xs">
      <iframe
        ref={frame}
        title={title}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={note.html}
        onLoad={() => {
          setLoads((n) => n + 1);
        }}
        style={{ width: '100%', height, border: 0, borderRadius: 8, background: '#fff' }}
      />
      {note.missingPictures > 0 && (
        <Text size="sm" c="dimmed">
          {note.missingPictures === 1
            ? "1 picture isn't shown: the note only links to it, and the picture itself is on another website."
            : `${String(note.missingPictures)} pictures aren't shown: the note only links to them, and the pictures themselves are on another website.`}
        </Text>
      )}
    </Stack>
  );
}
