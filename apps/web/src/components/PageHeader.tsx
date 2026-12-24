import { Group, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

interface PageHeaderProps {
  /** Small coloured line above the title, e.g. "Medical record". */
  eyebrow?: string;
  title: string;
  /** A line under the title, e.g. who the page is about. */
  description?: ReactNode;
  /** The page's main action (e.g. an Upload button), shown on the right. */
  action?: ReactNode;
}

/** The heading every page starts with. */
export function PageHeader({ eyebrow, title, description, action }: PageHeaderProps) {
  return (
    <Group justify="space-between" align="flex-end" wrap="nowrap" gap="md">
      <Stack gap={2}>
        {eyebrow && (
          <Text size="xs" fw={600} c="plum.7">
            {eyebrow}
          </Text>
        )}
        <Title order={1} fz={{ base: '1.875rem', sm: '2.5rem' }}>
          {title}
        </Title>
        {description && (
          <Text size="sm" c="dimmed">
            {description}
          </Text>
        )}
      </Stack>
      {action}
    </Group>
  );
}
