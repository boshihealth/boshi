import { Alert, Badge, Group, Paper, Stack, Text, UnstyledButton } from '@mantine/core';
import { formatRecordDate, type RecordItem } from '../../member/records.ts';

interface RecordListProps {
  items: RecordItem[];
  /** Shown when there is nothing, e.g. "No vaccines yet." */
  empty: string;
  error?: string | undefined;
  /** Makes each item a button, e.g. to open a document. */
  onOpen?: (id: string) => void;
}

/** A plain list of records: title, date, a detail line and where each came from. */
export function RecordList({ items, empty, error, onOpen }: RecordListProps) {
  if (error) {
    return <Alert color="red">{error}</Alert>;
  }
  if (items.length === 0) {
    return (
      <Text c="dimmed" size="sm">
        {empty}
      </Text>
    );
  }
  return (
    <Stack gap="xs">
      {items.map((item) => (
        <RecordRow key={item.id} item={item} onOpen={onOpen} />
      ))}
    </Stack>
  );
}

function RecordRow({
  item,
  onOpen,
}: {
  item: RecordItem;
  onOpen?: ((id: string) => void) | undefined;
}) {
  const date = formatRecordDate(item.date);
  const body = (
    <Paper withBorder p="sm" radius="md">
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
        <Text fw={600} style={{ overflowWrap: 'anywhere' }}>
          {item.title}
        </Text>
        {date && (
          <Text size="sm" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
            {date}
          </Text>
        )}
      </Group>
      {item.detail && <Text size="sm">{item.detail}</Text>}
      <Group gap="xs" mt={4}>
        {item.source && (
          <Text size="xs" c="dimmed">
            {item.source}
          </Text>
        )}
        {item.needsReview && (
          <Badge size="xs" color="yellow" variant="light">
            Check this
          </Badge>
        )}
      </Group>
    </Paper>
  );
  if (!onOpen) {
    return body;
  }
  return (
    <UnstyledButton
      onClick={() => {
        onOpen(item.id);
      }}
      aria-label={`Open ${item.title}`}
    >
      {body}
    </UnstyledButton>
  );
}
