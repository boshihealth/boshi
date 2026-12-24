import { Alert, Button, Card, Group, NativeSelect, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import type { Patient } from '@medplum/fhirtypes';
import { useState } from 'react';
import { memberDisplayName } from '../../household.ts';
import { linkMeToMember } from '../../people/people.ts';

interface ThisIsMeProps {
  /** Family members who are not someone else's login. */
  patients: readonly Patient[];
  onLinked: () => void;
}

/**
 * For households set up before the installer became the first member: a one-time choice that
 * links the signed-in admin to their own family member, so they are one person in Boshi.
 */
export function ThisIsMe({ patients, onLinked }: ThisIsMeProps) {
  const medplum = useMedplum();
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = patients.find((p) => p.id === choice);

  async function link() {
    if (!chosen) {
      return;
    }
    setBusy(true);
    try {
      await linkMeToMember(medplum, chosen);
      notifications.show({ message: `Done. You’re ${memberDisplayName(chosen)} in Boshi now.` });
      onLinked();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : "Couldn't link you. Please try again.",
      });
      setBusy(false);
    }
  }

  return (
    <Card withBorder bg="var(--mantine-color-plum-0)">
      <Stack gap="sm">
        <div>
          <Text fw={600}>Which family member are you?</Text>
          <Text size="sm" c="dimmed">
            Your login isn’t linked to anyone in the family yet. Pick yourself, so Boshi knows your
            own health record is yours.
          </Text>
        </div>
        {patients.length === 0 ? (
          <Alert color="yellow">Add yourself as a family member first, then come back here.</Alert>
        ) : (
          <Group align="flex-end" wrap="wrap" gap="sm">
            <NativeSelect
              aria-label="Which family member are you?"
              style={{ flex: 1, minWidth: 200 }}
              value={choice}
              data={[
                { value: '', label: 'Choose…', disabled: true },
                ...patients.map((p) => ({ value: p.id ?? '', label: memberDisplayName(p) })),
              ]}
              onChange={(e) => {
                setChoice(e.currentTarget.value);
              }}
            />
            <Button disabled={!chosen} loading={busy} onClick={() => void link()}>
              This is me
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}
