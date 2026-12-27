import { Code, List, Stack, Text } from '@mantine/core';
import { formatRecordDate } from '../member/records.ts';
import type { UsageStatus } from './usage.ts';
import { FEATURE_NAMES } from './usageData.ts';

/** Everything in the household's last usage summary, for its admins. */
export function LastSent({ lastSent }: { lastSent: UsageStatus['lastSent'] }) {
  if (!lastSent) {
    return (
      <Text size="sm" c="dimmed">
        Nothing has been sent yet. A summary goes out the night after a day Boshi was used.
      </Text>
    );
  }
  const { summary } = lastSent;
  const features = FEATURE_NAMES.filter(([feature]) => summary.features[feature]);
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        What was used on {formatRecordDate(summary.day)}
      </Text>
      <List size="sm" spacing={4}>
        {features.map(([feature, name]) => (
          <List.Item key={feature}>
            {name}: {summary.features[feature]}
          </List.Item>
        ))}
        {summary.errors.map((e) => (
          <List.Item key={`${e.type} ${e.place}`}>
            Error {e.type} at <Code>{e.place}</Code>: {e.count}
          </List.Item>
        ))}
        <List.Item>
          Boshi {summary.boshiVersion}, Medplum {summary.medplumVersion}
        </List.Item>
        <List.Item style={{ overflowWrap: 'anywhere' }}>
          Your household’s random ID: <Code>{summary.household}</Code>
        </List.Item>
      </List>
    </Stack>
  );
}
