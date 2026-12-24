import { Alert, Button, Code, List, Stack, Text, Title } from '@mantine/core';
import type { DefaultLoginStatus } from './defaultLogin.ts';

interface DefaultLoginWarningProps {
  status: Exclude<DefaultLoginStatus, 'safe'>;
  checking: boolean;
  onRetry: () => void;
}

/**
 * Shown instead of setup while Medplum's publicly known admin login works (ADR-016), or while it
 * could not be checked. Medplum only reads the admin login from its settings when it first fills
 * its database, so changing deploy/.env alone is not enough: the empty database must be reset.
 */
export function DefaultLoginWarning({ status, checking, onRetry }: DefaultLoginWarningProps) {
  if (status === 'unknown') {
    return (
      <Stack>
        <Title order={3}>Checking your server</Title>
        <Text>
          Before setting up, Boshi makes sure your server is not using a publicly known admin
          password. The server didn't answer that check. Make sure it is running, then try again.
        </Text>
        <Button onClick={onRetry} loading={checking} w="fit-content">
          Try again
        </Button>
      </Stack>
    );
  }
  return (
    <Stack>
      <Title order={3}>Secure your server first</Title>
      <Alert color="red" title="Setup can't continue yet">
        This server still accepts Medplum's publicly known admin login (admin@example.com). Anyone
        who can reach your server could use it to see and change your family's records.
      </Alert>
      <Text>
        On the computer that runs Boshi, in Boshi's <Code>deploy</Code> folder:
      </Text>
      <List type="ordered" spacing="xs">
        <List.Item>
          Stop the server and clear its data with <Code>docker compose down -v</Code>. No family
          records are lost: setup hasn't saved anything yet.
        </List.Item>
        <List.Item>
          Choose your own admin email and password: run <Code>./scripts/generate-env.sh</Code>, or
          set <Code>BOSHI_ADMIN_EMAIL</Code> and <Code>BOSHI_ADMIN_PASSWORD</Code> in{' '}
          <Code>deploy/.env</Code> (see <Code>deploy/README.md</Code>).
        </List.Item>
        <List.Item>
          Start it again with <Code>docker compose up -d</Code>, then sign in here with your new
          admin email.
        </List.Item>
      </List>
      <Text size="sm" c="dimmed">
        Already keeping other data on this server? Instead of clearing it, change the password of
        admin@example.com in Medplum's admin app, then check again.
      </Text>
      <Button variant="default" onClick={onRetry} loading={checking} w="fit-content">
        Check again
      </Button>
    </Stack>
  );
}
