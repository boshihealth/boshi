import { Badge, Box, Group, Stack, Text, UnstyledButton } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import { surfaces } from '../theme.ts';
import type { LabResult } from './labs.ts';

/** What the lab said about a result besides its value. */
export function LabBadges({ result }: { result: LabResult }) {
  return (
    <>
      {result.flag && (
        <Badge color="bark" tt="none">
          {result.flag}
        </Badge>
      )}
      {result.status && (
        <Badge color="gray" tt="none">
          {result.status}
        </Badge>
      )}
    </>
  );
}

function Row({ result, more }: { result: LabResult; more: boolean }) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="md" py="sm">
      <Box miw={0} flex={1}>
        <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
          {result.name}
        </Text>
        <Group gap="xs" mt={2}>
          <Text fw={600} style={{ fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
            {result.value}
          </Text>
          <LabBadges result={result} />
        </Group>
        {result.range && (
          <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            Lab's normal range: {result.range}
          </Text>
        )}
      </Box>
      {more && <IconChevronRight size={18} aria-hidden style={{ flexShrink: 0 }} />}
    </Group>
  );
}

/** A report's results, one per line. With `onOpen`, each opens that test over time. */
export function LabRows({
  results,
  onOpen,
}: {
  results: readonly LabResult[];
  onOpen?: (result: LabResult) => void;
}) {
  return (
    <Stack component="ul" gap={0} p={0} m={0} style={{ listStyle: 'none' }}>
      {results.map((result) => (
        <li key={result.id} style={{ borderTop: `1px solid ${surfaces.border}` }}>
          {onOpen ? (
            <UnstyledButton
              w="100%"
              onClick={() => {
                onOpen(result);
              }}
            >
              <Row result={result} more />
            </UnstyledButton>
          ) : (
            <Row result={result} more={false} />
          )}
        </li>
      ))}
    </Stack>
  );
}
