import { CloseButton, Stack, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import type { DateFilter } from '../member/date-filter.ts';
import { DateRangeFilter } from './DateRangeFilter.tsx';

/** Search on top, filters in a row below: the same on Documents and on Labs & Logs. */
export function ListFilters({
  label,
  placeholder,
  query,
  onQueryChange,
  dates,
  onDatesChange,
  children,
}: {
  /** The search box's name for screen readers. */
  label: string;
  placeholder: string;
  query: string;
  onQueryChange: (query: string) => void;
  dates: DateFilter;
  onDatesChange: (dates: DateFilter) => void;
  /** Another filter, shown before the dates. */
  children?: ReactNode;
}) {
  return (
    <Stack w="100%" maw={480}>
      <TextInput
        aria-label={label}
        placeholder={placeholder}
        leftSection={<IconSearch size={18} />}
        radius="xl"
        size="md"
        value={query}
        onChange={(e) => {
          onQueryChange(e.currentTarget.value);
        }}
        rightSection={
          query ? (
            <CloseButton
              aria-label="Clear search"
              onClick={() => {
                onQueryChange('');
              }}
            />
          ) : undefined
        }
      />
      <DateRangeFilter value={dates} onChange={onDatesChange}>
        {children}
      </DateRangeFilter>
    </Stack>
  );
}
