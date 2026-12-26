import { Alert, Button, Group, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useFreshKey } from './keep-fresh.ts';

/** The app's script in this page. Its name changes with every build that changes the app. */
const runningScript = () =>
  document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? undefined;

/** Whether the server now has another version of the app than the one in this page. */
async function wasUpdated(): Promise<boolean> {
  const script = runningScript();
  if (!script) {
    return false;
  }
  try {
    const response = await fetch('/', { cache: 'no-store' });
    const page = response.ok ? await response.text() : '';
    // Only Boshi's own page counts, not an error page from something in front of it.
    return page.includes('id="root"') && !page.includes(`"${script}"`);
  } catch {
    return false;
  }
}

/**
 * Says so when Boshi was updated while this page was open: the old page may not work with the new
 * server. It doesn't reload by itself, as someone may be typing.
 */
export function UpdatedNotice() {
  const freshKey = useFreshKey();
  const [updated, setUpdated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void wasUpdated().then((is) => {
      if (!cancelled) {
        setUpdated(is);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [freshKey]);

  if (!updated) {
    return null;
  }
  return (
    <Alert color="yellow" mb="lg" role="status">
      <Group justify="space-between">
        <Text size="sm">Boshi was updated. Reload to use the new version.</Text>
        <Button
          size="xs"
          onClick={() => {
            window.location.reload();
          }}
        >
          Reload
        </Button>
      </Group>
    </Alert>
  );
}
