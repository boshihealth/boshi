import { Group, Loader, Stack, Text, ThemeIcon, UnstyledButton } from '@mantine/core';
import { IconCheck, IconChevronRight, IconHome } from '@tabler/icons-react';
import { surfaces } from '../theme.ts';
import { lastHousehold, type HouseholdOption } from './households.ts';

interface HouseholdChoiceProps {
  households: readonly HouseholdOption[];
  /** The household being opened, which shows a spinner. */
  busyProjectId?: string | undefined;
  /** The household that is open now, if any (ticked, and can't be chosen again). */
  currentProjectId?: string | undefined;
  onChoose: (projectId: string) => void;
}

/** A big, tappable row per household, with the one opened last on this device marked. */
export function HouseholdChoice({
  households,
  busyProjectId,
  currentProjectId,
  onChoose,
}: HouseholdChoiceProps) {
  const last = lastHousehold();
  return (
    <Stack gap="sm">
      {households.map((h) => {
        const current = h.projectId === currentProjectId;
        const note = current ? 'Open now' : h.projectId === last ? 'Opened last time' : undefined;
        return (
          <UnstyledButton
            key={h.projectId}
            disabled={current || !!busyProjectId}
            aria-current={current ? 'true' : undefined}
            onClick={() => {
              onChoose(h.projectId);
            }}
            p="md"
            style={{
              border: `1px solid ${current ? 'var(--mantine-color-plum-4)' : surfaces.border}`,
              borderRadius: 'var(--mantine-radius-lg)',
              background: current ? surfaces.recessed : surfaces.card,
              minHeight: 64,
            }}
          >
            <Group wrap="nowrap" gap="md">
              <ThemeIcon size={40} radius="xl" variant="light" color="plum">
                <IconHome size={20} />
              </ThemeIcon>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Text fw={600} truncate>
                  {h.name}
                </Text>
                {note && (
                  <Text size="sm" c="dimmed">
                    {note}
                  </Text>
                )}
              </div>
              {busyProjectId === h.projectId ? (
                <Loader size="sm" />
              ) : current ? (
                <IconCheck size={20} color="var(--mantine-color-plum-7)" />
              ) : (
                <IconChevronRight size={20} color={surfaces.mutedText} />
              )}
            </Group>
          </UnstyledButton>
        );
      })}
    </Stack>
  );
}
