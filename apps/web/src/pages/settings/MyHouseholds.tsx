import { List, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { loadMyHouseholds, type MyHousehold } from '../../households/linked.ts';
import { SettingsSection } from './SettingsSection.tsx';

/**
 * For someone in more than one household: which, and what that means. Shown to everyone, admin or
 * not, as it is about themselves. Nothing shows for one household, or if the accounts service
 * can't be reached.
 */
export function MyHouseholds() {
  const medplum = useMedplum();
  const [households, setHouseholds] = useState<MyHousehold[]>([]);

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
  }, [medplum]);

  if (households.length < 2) {
    return null;
  }
  return (
    <SettingsSection
      title="Your households"
      description="You’re the same person in each. Your name and birth date stay the same in all of them; health records stay in the household they were added to."
    >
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
    </SettingsSection>
  );
}
