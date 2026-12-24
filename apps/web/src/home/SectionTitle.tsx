import { Group, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

/** A Home section heading, with an optional small note or action on the right. */
export function SectionTitle({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <Group justify="space-between" align="baseline" wrap="nowrap">
      <Title order={2} fz={{ base: '1.375rem', sm: '1.5rem' }}>
        {title}
      </Title>
      {typeof aside === 'string' ? (
        <Text size="xs" fw={600} c="dimmed">
          {aside}
        </Text>
      ) : (
        aside
      )}
    </Group>
  );
}
