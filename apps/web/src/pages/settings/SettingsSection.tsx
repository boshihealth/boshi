import { Paper, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

interface SettingsSectionProps {
  title?: string;
  description?: string;
  children: ReactNode;
}

/** One card on the Settings page. */
export function SettingsSection({ title, description, children }: SettingsSectionProps) {
  return (
    <Paper component="section" withBorder p={{ base: 'md', sm: 'lg' }}>
      <Stack gap="sm">
        {(title ?? description) && (
          <div>
            {title && <Title order={3}>{title}</Title>}
            {description && (
              <Text size="sm" c="dimmed">
                {description}
              </Text>
            )}
          </div>
        )}
        {children}
      </Stack>
    </Paper>
  );
}
