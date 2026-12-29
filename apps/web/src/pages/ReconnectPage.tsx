import { Button, Center, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Logo } from '../components/Logo.tsx';

const EVERY_MS = 10_000;

/**
 * Still signed in on this device, but the server didn't answer when the app opened, e.g. away
 * from home without the VPN. Tries again by itself, and goes on as soon as it does.
 */
export function ReconnectPage({
  onReached = () => {
    window.location.reload();
  },
}: {
  /** Opens the app afresh; there is nothing on this page to lose. */
  onReached?: () => void;
}) {
  const medplum = useMedplum();
  const [busy, setBusy] = useState(false);
  const trying = useRef(false);

  const retry = useCallback(async () => {
    if (trying.current) {
      return;
    }
    trying.current = true;
    try {
      // Not setActiveLogin: it clears the saved login first, and then Medplum reloads every other
      // tab, with whatever was being typed there.
      await medplum.get('auth/me', { cache: 'no-cache' });
      // Renewing the session can have opened the app already.
      if (!medplum.getProfile()) {
        onReached();
      }
    } catch {
      // Still not there, or no longer signed in: then the app shows the sign-in page.
    } finally {
      trying.current = false;
    }
  }, [medplum, onReached]);

  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === 'visible') {
        void retry();
      }
    };
    const timer = setInterval(onReturn, EVERY_MS);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('online', onReturn);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, [retry]);

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder shadow="sm" p="xl" w="100%" maw={420}>
        <Stack>
          <Group gap="sm" wrap="nowrap">
            <Logo size={44} />
            <Title order={2}>Can't reach Boshi</Title>
          </Group>
          <Text>
            You're still signed in, but your Boshi server isn't answering. If you're away from home,
            check that your VPN is on.
          </Text>
          <Text size="sm" c="dimmed">
            This page keeps trying, and opens Boshi when it gets through.
          </Text>
          <Button
            loading={busy}
            onClick={() => {
              setBusy(true);
              void retry().finally(() => {
                setBusy(false);
              });
            }}
          >
            Try again
          </Button>
          <Button
            variant="subtle"
            onClick={() => {
              medplum.clearActiveLogin();
            }}
          >
            Sign in again
          </Button>
        </Stack>
      </Paper>
    </Center>
  );
}
