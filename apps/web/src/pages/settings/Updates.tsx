import { Alert, Button, Code, Group, Stack, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { checkForUpdates, UPDATE_COMMAND, useUpdateStatus } from '../../settings/updates.ts';

/** Whether there is a newer Boshi, and how to get it (ADR-025). Household admins only. */
export function Updates() {
  const medplum = useMedplum();
  const status = useUpdateStatus();
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<string>();

  if (!status) {
    return null;
  }
  const { enabled, newer, checkedAt } = status;

  const check = async () => {
    setChecking(true);
    setResult(undefined);
    try {
      if (!(await checkForUpdates(medplum))) {
        setResult('GitHub, where new versions are published, can’t be reached. Try again later.');
      }
    } catch (err) {
      setResult(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <Stack gap="xs">
      {newer && (
        <Alert title={`Boshi ${newer.version} is available`}>
          <Stack gap="sm">
            <Text size="sm">
              To update, run this on the computer that runs Boshi, in Boshi’s folder. It backs up
              first, and Boshi is off while it works.
            </Text>
            <Code block>{UPDATE_COMMAND}</Code>
          </Stack>
        </Alert>
      )}
      {!newer && (
        <Text size="sm">
          {!enabled
            ? 'Checking for updates is turned off on this server.'
            : checkedAt
              ? 'Boshi is up to date.'
              : 'Your server hasn’t checked for a newer version yet.'}
        </Text>
      )}
      {enabled && (
        <Group gap="sm">
          <Button variant="default" size="sm" loading={checking} onClick={() => void check()}>
            Check for updates
          </Button>
          {checkedAt && (
            <Text size="sm" c="dimmed">
              Last checked{' '}
              {new Date(checkedAt).toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short',
              })}
            </Text>
          )}
        </Group>
      )}
      <div role="status">{result && <Text size="sm">{result}</Text>}</div>
    </Stack>
  );
}
