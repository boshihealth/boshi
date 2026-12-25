import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Divider,
  Group,
  SimpleGrid,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconPlus, type Icon } from '@tabler/icons-react';
import { Fragment, useState } from 'react';
import { formatRecordDate, type BadgeTone, type RecordItem } from '../../member/records.ts';
import { alsoFrom } from '../../member/same-record.ts';
import { surfaces } from '../../theme.ts';

/** How many items a section shows before "Show all". */
const FIRST_FEW = 5;

export const BADGE_COLORS: Record<BadgeTone, string> = {
  good: 'shiso',
  attention: 'bark',
  neutral: 'gray',
};

/** A button in a section's header, e.g. "Add visit". */
export interface SectionAction {
  label: string;
  onClick: () => void;
}

interface SummarySectionProps {
  title: string;
  icon: Icon;
  /** The add button's words, e.g. "Add medication". */
  addLabel?: string;
  onAdd?: () => void;
  /** Several add buttons instead of one. */
  actions?: SectionAction[];
  items: RecordItem[];
  /** Shown when there is nothing yet. */
  empty: string;
  error?: string | undefined;
  onOpen: (item: RecordItem) => void;
}

/**
 * One part of the health summary: a card with its current items and an add button. What has
 * ended and what the family hid are folded into one "Hidden and past" group, closed at first.
 */
export function SummarySection({
  title,
  icon: SectionIcon,
  addLabel,
  onAdd,
  actions,
  items,
  empty,
  error,
  onOpen,
}: SummarySectionProps) {
  const [showAll, setShowAll] = useState(false);
  const [showFolded, setShowFolded] = useState(false);
  const isFolded = (i: RecordItem) => i.inactive === true || i.hidden === true;
  const current = items.filter((i) => !isFolded(i));
  const folded = items.filter(isFolded);
  const visible = showAll ? current : current.slice(0, FIRST_FEW);
  const buttons = actions ?? (addLabel && onAdd ? [{ label: addLabel, onClick: onAdd }] : []);
  return (
    <Card component="section" aria-label={title}>
      {/* With several buttons they wrap under the title on a phone. */}
      <Group justify="space-between" wrap={buttons.length > 1 ? 'wrap' : 'nowrap'} mb="sm" gap="xs">
        <Group gap="sm" wrap="nowrap">
          <SectionIcon size={22} stroke={1.75} color="var(--mantine-color-plum-7)" aria-hidden />
          <Title order={2} fz="h3">
            {title}
          </Title>
        </Group>
        <Group gap="xs">
          {buttons.map((b) => (
            <Button
              key={b.label}
              variant="light"
              size="compact-sm"
              radius="xl"
              leftSection={<IconPlus size={14} aria-hidden />}
              onClick={b.onClick}
            >
              {b.label}
            </Button>
          ))}
        </Group>
      </Group>
      {error ? (
        <Alert color="red">{error}</Alert>
      ) : items.length === 0 ? (
        <Text c="dimmed" size="sm">
          {empty}
        </Text>
      ) : (
        <Stack gap={0}>
          {current.length === 0 && (
            <Text c="dimmed" size="sm" pb="xs">
              Nothing current.
            </Text>
          )}
          {visible.map((item, i) => (
            <Fragment key={item.id || i}>
              {i > 0 && <Divider color={surfaces.border} />}
              <SummaryRow item={item} onOpen={onOpen} />
            </Fragment>
          ))}
          {current.length > FIRST_FEW && (
            <Anchor
              component="button"
              type="button"
              size="sm"
              mt="xs"
              onClick={() => {
                setShowAll(!showAll);
              }}
            >
              {showAll ? 'Show fewer' : `Show all ${String(current.length)}`}
            </Anchor>
          )}
          {folded.length > 0 && (
            <>
              <Divider color={surfaces.border} mt={current.length > 0 ? 'xs' : 0} />
              <UnstyledButton
                py="sm"
                aria-expanded={showFolded}
                onClick={() => {
                  setShowFolded(!showFolded);
                }}
              >
                <Group gap={6} wrap="nowrap">
                  {showFolded ? (
                    <IconChevronDown size={16} aria-hidden />
                  ) : (
                    <IconChevronRight size={16} aria-hidden />
                  )}
                  <Text size="sm" fw={600} c="dimmed">
                    Hidden and past ({folded.length})
                  </Text>
                </Group>
              </UnstyledButton>
              {showFolded &&
                folded.map((item, i) => (
                  <Fragment key={item.id || `folded-${String(i)}`}>
                    {i > 0 && <Divider color={surfaces.border} />}
                    <SummaryRow item={item} onOpen={onOpen} />
                  </Fragment>
                ))}
            </>
          )}
        </Stack>
      )}
    </Card>
  );
}

function SummaryRow({ item, onOpen }: { item: RecordItem; onOpen: (item: RecordItem) => void }) {
  const doctor = item.facts?.find((f) => f.label === 'Eye doctor')?.value;
  const line = item.eyes
    ? [doctor, formatRecordDate(item.date)].filter(Boolean).join(' · ')
    : item.detail;
  return (
    <UnstyledButton
      py="sm"
      onClick={() => {
        onOpen(item);
      }}
      aria-label={`${item.title}, details`}
      style={{ borderRadius: 'var(--mantine-radius-sm)' }}
    >
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
        <Box style={{ minWidth: 0 }}>
          <Text
            fw={600}
            c={item.inactive || item.hidden ? 'dimmed' : undefined}
            style={{ overflowWrap: 'anywhere' }}
          >
            {item.title}
          </Text>
          {line && (
            <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              {line}
            </Text>
          )}
          {(item.source ?? item.copies) && (
            <Text size="xs" c="dimmed" mt={2}>
              {[item.source, ...(item.copies ?? []).map(alsoFrom)].filter(Boolean).join(' · ')}
            </Text>
          )}
        </Box>
        <Stack gap={4} align="flex-end" style={{ flexShrink: 0 }}>
          {item.badges?.map((b) => (
            <Badge key={b.label} color={BADGE_COLORS[b.tone]} size="sm" tt="none">
              {b.label}
            </Badge>
          ))}
          {item.hidden && (
            <Badge color="gray" variant="outline" size="sm" tt="none">
              Hidden
            </Badge>
          )}
          {item.needsReview && (
            <Badge color="bark" variant="outline" size="sm" tt="none">
              Check this
            </Badge>
          )}
        </Stack>
      </Group>
      {item.eyes && item.eyes.length > 0 && (
        <SimpleGrid cols={2} spacing="xs" mt="xs">
          {item.eyes.map((eye) => (
            <Box key={eye.label} p="xs" bg={surfaces.recessed} style={{ borderRadius: 8 }}>
              <Text size="xs" fw={600}>
                {eye.label}
              </Text>
              <Text size="sm" ff="monospace">
                {eye.value || '—'}
              </Text>
            </Box>
          ))}
        </SimpleGrid>
      )}
    </UnstyledButton>
  );
}
