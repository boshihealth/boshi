import { Button, Group, Select, Stack, Text } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import type { ReactNode } from 'react';
import { parseTypedDate } from '../household.ts';
import {
  DATE_PRESETS,
  dateFilterProblem,
  type DateFilter,
  type DatePreset,
} from '../member/date-filter.ts';

/** Which dates to show: a usual period, or a From and To where either can be left open. */
export function DateRangeFilter({
  value,
  onChange,
  children,
}: {
  value: DateFilter;
  onChange: (filter: DateFilter) => void;
  /** Another filter, to put before this one in the same row. */
  children?: ReactNode;
}) {
  const problem = dateFilterProblem(value);
  const end = (key: 'from' | 'to', label: string) => (
    <DateInput
      label={label}
      placeholder="MM/DD/YYYY"
      valueFormat="MM/DD/YYYY"
      dateParser={parseTypedDate}
      clearable
      value={value[key] || null}
      onChange={(d) => {
        onChange({ ...value, [key]: d ?? '' });
      }}
    />
  );
  return (
    <Stack gap="sm">
      <Group grow gap="sm" wrap="nowrap">
        {children}
        <Select
          aria-label="Filter by date"
          radius="xl"
          size="md"
          allowDeselect={false}
          data={DATE_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
          value={value.preset}
          onChange={(preset) => {
            onChange({ ...value, preset: preset as DatePreset });
          }}
        />
      </Group>
      {value.preset === 'custom' && (
        <Group grow gap="sm" align="flex-start">
          {end('from', 'From')}
          {end('to', 'To')}
        </Group>
      )}
      {problem && (
        <Text size="sm" c="red" role="alert">
          {problem}
        </Text>
      )}
    </Stack>
  );
}

/** Says when a date filter left nothing, or hid things that have no date, with a way out. */
export function DateFilterNotice({
  empty,
  undated,
  onClear,
}: {
  /** What to say when nothing is left; leave it out when something is. */
  empty?: string | undefined;
  /** What was hidden for having no date, e.g. "2 documents". */
  undated?: string | undefined;
  onClear: () => void;
}) {
  if (!empty && !undated) {
    return null;
  }
  return (
    <Stack gap={4} align="flex-start">
      {empty && <Text c="dimmed">{empty}</Text>}
      {undated && (
        <Text size="sm" c="dimmed">
          Hidden because there is no date: {undated}.
        </Text>
      )}
      <Button variant="subtle" size="compact-sm" px={0} onClick={onClear}>
        Show all dates
      </Button>
    </Stack>
  );
}
