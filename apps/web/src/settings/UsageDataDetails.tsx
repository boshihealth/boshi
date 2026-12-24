import { List, SimpleGrid, Stack, Switch, Text } from '@mantine/core';
import { USAGE_DATA_NEVER_SENT, USAGE_DATA_SENT } from './usageData.ts';

interface UsageDataSwitchProps {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}

/** The usage-data on/off switch, with the exact list of what is and isn't sent. */
export function UsageDataSwitch({ checked, onChange, disabled = false }: UsageDataSwitchProps) {
  return (
    <Stack gap="md">
      <Switch
        size="md"
        label="Send anonymous usage data"
        description={checked ? 'On' : 'Off. Nothing is sent.'}
        checked={checked}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.currentTarget.checked);
        }}
      />
      <UsageDataLists />
    </Stack>
  );
}

/** What Boshi sends, and never sends. */
export function UsageDataLists() {
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
      <div>
        <Text fw={600} size="sm" mb={4}>
          What is sent
        </Text>
        <List size="sm" spacing={4}>
          {USAGE_DATA_SENT.map((item) => (
            <List.Item key={item}>{item}</List.Item>
          ))}
        </List>
      </div>
      <div>
        <Text fw={600} size="sm" mb={4}>
          Never sent
        </Text>
        <List size="sm" spacing={4}>
          {USAGE_DATA_NEVER_SENT.map((item) => (
            <List.Item key={item}>{item}</List.Item>
          ))}
        </List>
      </div>
    </SimpleGrid>
  );
}
