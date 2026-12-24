import { Card, Flex, SimpleGrid, Stack, Text, ThemeIcon } from '@mantine/core';
import {
  IconBell,
  IconCalendarPlus,
  IconDental,
  IconMessageCircleHeart,
  IconScale,
  type Icon,
} from '@tabler/icons-react';
import { MEASUREMENT_TYPES, type MeasurementType } from '../logs/measurements.ts';
import type { VisitFormKind } from './LogVisitModal.tsx';
import { SectionTitle } from './SectionTitle.tsx';
import { cardButtonStyle } from './styles.ts';

const MEASUREMENT_ICONS: Record<string, Icon> = { weight: IconScale };

interface Shortcut {
  key: string;
  label: string;
  hint: string;
  icon: Icon;
  color: string;
  onClick: () => void;
}

interface QuickLogProps {
  onLog: (type: MeasurementType) => void;
  onAddAppointment: () => void;
  onAddReminder: () => void;
  onLogVisit: (form: VisitFormKind) => void;
}

/** One-tap shortcuts for the things logged most often. */
export function QuickLog({ onLog, onAddAppointment, onAddReminder, onLogVisit }: QuickLogProps) {
  const shortcuts: Shortcut[] = [
    ...MEASUREMENT_TYPES.map((t) => ({
      key: t.id,
      label: t.actionLabel,
      hint: 'For anyone in the family',
      icon: MEASUREMENT_ICONS[t.id] ?? IconScale,
      color: 'bark',
      onClick: () => {
        onLog(t);
      },
    })),
    {
      key: 'appointment',
      label: 'Add appointment',
      hint: 'Visits, checkups, therapy',
      icon: IconCalendarPlus,
      color: 'plum',
      onClick: onAddAppointment,
    },
    {
      key: 'reminder',
      label: 'Add reminder',
      hint: 'Refills, forms, shots',
      icon: IconBell,
      color: 'shiso',
      onClick: onAddReminder,
    },
    {
      key: 'dental-visit',
      label: 'Log dental visit',
      hint: 'Checkups, cleanings',
      icon: IconDental,
      color: 'shiso',
      onClick: () => {
        onLogVisit('dental');
      },
    },
    {
      key: 'therapy-visit',
      label: 'Log therapy visit',
      hint: 'Therapy, psychiatry',
      icon: IconMessageCircleHeart,
      color: 'plum',
      onClick: () => {
        onLogVisit('therapy');
      },
    },
  ];
  return (
    <Stack gap="sm">
      <SectionTitle title="Quick log" />
      {/* Three side by side even on a phone: icon over a short label there, with a hint on wider screens. */}
      <SimpleGrid cols={3} spacing="sm">
        {shortcuts.map((s) => (
          <Card
            key={s.key}
            component="button"
            onClick={s.onClick}
            p={{ base: 'sm', sm: 'md' }}
            style={cardButtonStyle}
          >
            <Flex
              direction={{ base: 'column', sm: 'row' }}
              align="center"
              gap={{ base: 'xs', sm: 'md' }}
              ta={{ base: 'center', sm: 'left' }}
            >
              <ThemeIcon
                size={44}
                radius="xl"
                variant="light"
                color={s.color}
                style={{ flexShrink: 0 }}
              >
                <s.icon size={22} stroke={1.75} />
              </ThemeIcon>
              <div style={{ minWidth: 0 }}>
                <Text fw={600} size="sm" fz={{ sm: 'md' }} lh={1.3}>
                  {s.label}
                </Text>
                <Text size="sm" c="dimmed" truncate visibleFrom="sm">
                  {s.hint}
                </Text>
              </div>
            </Flex>
          </Card>
        ))}
      </SimpleGrid>
    </Stack>
  );
}
