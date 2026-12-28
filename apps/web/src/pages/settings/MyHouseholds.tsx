import { Button, Group, List, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { loadMyHouseholds, type MyHousehold } from '../../households/linked.ts';
import { NewHouseholdModal } from '../../households/NewHouseholdModal.tsx';
import { SettingsSection } from './SettingsSection.tsx';

/**
 * The households someone is in, and a way to start another. Shown to everyone, admin or not, as it
 * is about themselves. Nothing shows if the accounts service can't be reached, or if their login
 * isn't linked to a family member yet.
 */
export function MyHouseholds() {
  const medplum = useMedplum();
  const [households, setHouseholds] = useState<MyHousehold[]>([]);
  const [creating, setCreating] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadMyHouseholds(medplum)
      .then((list) => {
        if (!cancelled) {
          setHouseholds(list);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum, refreshKey]);

  if (households.length === 0) {
    return null;
  }
  const several = households.length > 1;
  return (
    <SettingsSection
      title="Your households"
      description={
        several
          ? 'You’re the same person in each. Your name and birth date stay the same in all of them; health records stay in the household they were added to.'
          : 'A server can hold more than one household, each with its own family, records and people who can sign in.'
      }
    >
      {several && (
        <>
          <List spacing={4} size="sm">
            {households.map((h) => (
              <List.Item key={h.householdId}>
                {h.name}
                {h.current && (
                  <Text span c="dimmed">
                    {' '}
                    (open now)
                  </Text>
                )}
                {h.admin && (
                  <Text span c="dimmed">
                    {' '}
                    · admin
                  </Text>
                )}
              </List.Item>
            ))}
          </List>
          <Text size="xs" c="dimmed">
            To open another, use Switch household in the settings menu.
          </Text>
        </>
      )}
      <Group>
        <Button
          variant="light"
          onClick={() => {
            setCreating(true);
          }}
        >
          Create another household
        </Button>
      </Group>
      {creating && (
        <NewHouseholdModal
          onCreated={() => {
            setRefreshKey((k) => k + 1);
          }}
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
    </SettingsSection>
  );
}
