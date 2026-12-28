import { Button, Group, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { validateHouseholdName } from '../../household.ts';
import { renameHousehold } from '../../settings/household.ts';
import { HouseholdLinks } from './HouseholdLinks.tsx';
import { SettingsSection } from './SettingsSection.tsx';
import { countUse } from '../../settings/usage.ts';

/** The household's name, and links to others. Admins can rename it; everyone else sees it. */
export function HouseholdSettings({
  canEdit,
  onUsersChanged,
}: {
  canEdit: boolean;
  onUsersChanged?: () => void;
}) {
  const medplum = useMedplum();
  const currentName = medplum.getProject()?.name ?? '';
  const [name, setName] = useState(currentName);
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const error = validateHouseholdName(name);
  const unchanged = name.trim() === currentName;

  async function save() {
    if (error) {
      setShowError(true);
      return;
    }
    setBusy(true);
    try {
      await renameHousehold(medplum, name);
      countUse('settings.rename-household');
      setName(name.trim());
      setShowError(false);
      notifications.show({ message: 'Household name saved.' });
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Could not save the name.',
      });
    } finally {
      setBusy(false);
    }
  }

  if (!canEdit) {
    return (
      <SettingsSection title="Household">
        <Text>{currentName}</Text>
        <Text size="sm" c="dimmed">
          Only a household admin can rename the household.
        </Text>
        <HouseholdLinks />
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Household">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Group align="flex-start" gap="sm" wrap="nowrap">
          <TextInput
            style={{ flex: 1 }}
            label="Household name"
            withAsterisk
            value={name}
            error={showError ? error : undefined}
            onChange={(e) => {
              setName(e.currentTarget.value);
            }}
          />
          <Button type="submit" mt={25} loading={busy} disabled={unchanged}>
            Save
          </Button>
        </Group>
      </form>
      <HouseholdLinks isAdmin onUsersChanged={onUsersChanged} />
    </SettingsSection>
  );
}
