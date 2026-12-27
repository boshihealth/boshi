import { Accordion, List, Stack, Switch, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { LastSent } from './LastSent.tsx';
import type { UsageStatus } from './usage.ts';
import { USAGE_DATA_HOW, USAGE_DATA_NEVER_SENT, USAGE_DATA_SENT } from './usageData.ts';

interface UsageDataSwitchProps {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  /** For the household's admins: adds what was last sent. */
  status?: UsageStatus | undefined;
}

/** The usage-data on/off switch, with the exact list of what is and isn't sent. */
export function UsageDataSwitch({
  checked,
  onChange,
  disabled = false,
  status,
}: UsageDataSwitchProps) {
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
      <UsageDataDetails status={checked ? status : undefined} />
    </Stack>
  );
}

/** What Boshi sends, never sends and last sent. Closed until someone wants to know. */
export function UsageDataDetails({ status }: { status?: UsageStatus | undefined }) {
  return (
    <Accordion multiple chevronPosition="left" styles={{ label: { paddingBlock: 10 } }}>
      <Detail title="What is sent">
        <Items items={USAGE_DATA_SENT} />
        <Text size="sm" c="dimmed" mt="sm">
          {USAGE_DATA_HOW}
        </Text>
      </Detail>
      <Detail title="What is never sent">
        <Items items={USAGE_DATA_NEVER_SENT} />
      </Detail>
      {status?.serverAllows && (
        <Detail title="Last sent">
          <LastSent lastSent={status.lastSent} />
        </Detail>
      )}
    </Accordion>
  );
}

function Detail({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Accordion.Item value={title}>
      <Accordion.Control>
        <Text fw={600} size="sm">
          {title}
        </Text>
      </Accordion.Control>
      <Accordion.Panel>{children}</Accordion.Panel>
    </Accordion.Item>
  );
}

function Items({ items }: { items: readonly string[] }) {
  return (
    <List size="sm" spacing={4}>
      {items.map((item) => (
        <List.Item key={item}>{item}</List.Item>
      ))}
    </List>
  );
}
