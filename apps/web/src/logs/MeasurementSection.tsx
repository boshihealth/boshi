import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Loader,
  Menu,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { Observation } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { IconDots, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useFreshKey } from '../components/keep-fresh.ts';
import { recall, startKeeping } from '../components/kept.ts';
import { ConfirmRemoveModal } from '../components/ConfirmRemoveModal.tsx';
import { DateFilterNotice } from '../components/DateRangeFilter.tsx';
import { formatDayTime, parseDateString } from '../home/dates.ts';
import { filterByDate, type DateRange } from '../member/date-filter.ts';
import { readAll } from '../member/read-all.ts';
import { LogMeasurementModal } from './LogMeasurementModal.tsx';
import {
  describeChange,
  measurementSearch,
  pointsInRange,
  RANGES,
  toPoints,
  unitOf,
  type MeasurementPoint,
  type MeasurementType,
  type RangeValue,
} from './measurements.ts';
import { TrendChart } from './TrendChart.tsx';
import { surfaces } from '../theme.ts';

interface MeasurementSectionProps {
  type: MeasurementType;
  patientId: string;
  /** Changes when something was logged elsewhere on the page, to reload. */
  refreshKey: number;
  /** Only entries from these days, in place of the chart's own time range. */
  dates?: DateRange | undefined;
  onClearDates: () => void;
  onLog: () => void;
  /** The unit to show values in (UCUM code), and a way to change it. */
  unit: string;
  onUnitChange: (unit: string) => void;
}

interface LoadedEntries {
  observations: Observation[];
  /** When they were loaded: the end of the chart's time range. */
  now: number;
}

/** The chart's start and end for the chosen dates, never past now. An open start is the first entry. */
function chartSpan(dates: DateRange, now: number): { from?: number; to: number } {
  const from = dates.from ? parseDateString(dates.from)?.getTime() : undefined;
  const lastDay = dates.to ? parseDateString(dates.to) : undefined;
  lastDay?.setHours(23, 59, 59);
  return {
    ...(from === undefined ? {} : { from }),
    to: Math.min(lastDay?.getTime() ?? now, now),
  };
}

/** One measurement type on the Logs tab: its trend chart and the list of entries. */
export function MeasurementSection({
  type,
  patientId,
  refreshKey,
  dates,
  onClearDates,
  onLog,
  unit,
  onUnitChange,
}: MeasurementSectionProps) {
  const medplum = useMedplum();
  const keptAs = `${type.id} ${patientId}`;
  const [loaded, setLoaded] = useState(() => recall<LoadedEntries>(medplum, keptAs));
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  const freshKey = useFreshKey();
  const [range, setRange] = useState<RangeValue>('30d');
  const [editing, setEditing] = useState<MeasurementPoint>();
  const [removing, setRemoving] = useState<MeasurementPoint>();
  const [removeBusy, setRemoveBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const keep = startKeeping<LoadedEntries>(medplum, keptAs);
    readAll(medplum, 'Observation', measurementSearch(type, patientId))
      .then((results) => {
        const read = { observations: results, now: Date.now() };
        keep(read);
        if (!cancelled) {
          setError(undefined);
          setLoaded(read);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && !recall(medplum, keptAs)) {
          setError(
            err instanceof Error ? err.message : `Could not load ${type.label.toLowerCase()}.`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, type, patientId, keptAs, refreshKey, reload, freshKey]);

  if (error) {
    return <Alert color="red">{error}</Alert>;
  }
  if (!loaded) {
    return <Loader />;
  }
  const { observations, now } = loaded;

  const unitLabel = unitOf(type, unit)?.label ?? unit;
  const every = toPoints(type, observations, unit);
  // Entries without a date never get here, so none are hidden for it.
  const all = filterByDate(every, dates, (p) => new Date(p.time).toISOString()).shown;
  const shown = dates ? all : pointsInRange(all, range, now);
  const rangeInfo = RANGES.find((r) => r.value === range);
  const latest = all.at(-1);

  if (every.length === 0) {
    return (
      <Card>
        <Stack align="flex-start" gap="sm">
          <Title order={3}>{type.label}</Title>
          <Text c="dimmed">
            No {type.label.toLowerCase()} logged yet. Add one to start seeing how it changes over
            time.
          </Text>
          <Button leftSection={<IconPlus size={18} />} onClick={onLog}>
            {type.actionLabel}
          </Button>
        </Stack>
      </Card>
    );
  }

  if (all.length === 0) {
    return (
      <Card>
        <Stack align="flex-start" gap="sm">
          <Title order={3}>{type.label}</Title>
          <DateFilterNotice
            empty={`No ${type.label.toLowerCase()} entries match these dates.`}
            onClear={onClearDates}
          />
        </Stack>
      </Card>
    );
  }

  async function markMistake(point: MeasurementPoint) {
    setRemoveBusy(true);
    try {
      // Kept, marked as a mistake, rather than deleted: the record's history stays (Key Logic 1).
      await medplum.updateResource<Observation>({
        ...point.observation,
        status: 'entered-in-error',
      });
      notifications.show({ message: `${type.label} entry removed.` });
      setRemoving(undefined);
      setReload((k) => k + 1);
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Could not remove this entry.',
      });
    } finally {
      setRemoveBusy(false);
    }
  }

  const describe = (p: MeasurementPoint) =>
    `${p.value.toFixed(type.decimals)} ${unitLabel}, ${formatDayTime(new Date(p.time))}`;

  const over = dates
    ? 'these dates'
    : range === 'all'
      ? 'all time'
      : `the last ${rangeInfo?.label ?? ''}`;
  const changeText =
    shown.length >= 2
      ? describeChange(shown, unitLabel, type.decimals, over)
      : `${shown.length === 1 ? '1 entry' : 'No entries'} in ${over}`;
  const chart = dates
    ? chartSpan(dates, now)
    : rangeInfo?.days
      ? { from: now - rangeInfo.days * 86400000, to: now }
      : {};

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
      <Card>
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <div>
            <Text size="sm" fw={600}>
              {type.label}
            </Text>
            {latest && (
              <Group gap={6} align="baseline">
                <Text ff="heading" fw={600} fz={32} lh={1.2}>
                  {latest.value.toFixed(type.decimals)}
                </Text>
                <Text size="sm" c="dimmed">
                  {unitLabel} · {dates ? 'latest in these dates' : 'latest'}
                </Text>
              </Group>
            )}
          </div>
          {type.units.length > 1 && (
            <SegmentedControl
              aria-label={`${type.label} unit`}
              size="xs"
              radius="xl"
              data={[...type.units].reverse().map((u) => ({ value: u.code, label: u.label }))}
              value={unit}
              onChange={(u) => {
                onUnitChange(u);
              }}
            />
          )}
        </Group>
        {!dates && (
          <SegmentedControl
            aria-label="Time range"
            mt="md"
            size="xs"
            radius="xl"
            fullWidth
            data={RANGES.map((r) => ({ value: r.value, label: r.label }))}
            value={range}
            onChange={(v) => {
              setRange(v as RangeValue);
            }}
          />
        )}
        <Card.Section inheritPadding mt="md">
          {shown.length > 0 ? (
            <TrendChart
              points={shown}
              unitLabel={unitLabel}
              decimals={type.decimals}
              color="var(--mantine-color-bark-7)"
              {...chart}
            />
          ) : (
            <Text c="dimmed" size="sm" py="xl" ta="center">
              Nothing logged in this time. Try a longer range.
            </Text>
          )}
        </Card.Section>
        <Text size="sm" c="dimmed" mt="sm">
          {changeText}
        </Text>
      </Card>

      <Card p={0}>
        <Group justify="space-between" px="lg" pt="lg" pb="sm">
          <Text size="sm" fw={600}>
            {dates ? 'Entries in these dates' : 'All entries'}
          </Text>
          <Badge color="gray" variant="light">
            {all.length}
          </Badge>
        </Group>
        <Stack gap={0} mah={360} style={{ overflowY: 'auto' }}>
          {[...all].reverse().map((p) => (
            <Group
              key={p.id}
              justify="space-between"
              wrap="nowrap"
              px="lg"
              py="sm"
              style={{ borderTop: `1px solid ${surfaces.border}` }}
            >
              <div>
                <Text fw={600} style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {p.value.toFixed(type.decimals)} {unitLabel}
                </Text>
                <Text size="xs" c="dimmed">
                  {formatDayTime(new Date(p.time))} · {p.sourceLabel}
                </Text>
              </div>
              {p.manual && (
                <Menu position="bottom-end" radius="lg" shadow="sm">
                  <Menu.Target>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size="lg"
                      radius="xl"
                      aria-label={`Options for ${p.value.toFixed(type.decimals)} ${unitLabel}, ${formatDayTime(new Date(p.time))}`}
                    >
                      <IconDots size={18} />
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item
                      leftSection={<IconPencil size={16} />}
                      onClick={() => {
                        setEditing(p);
                      }}
                    >
                      Edit entry
                    </Menu.Item>
                    <Menu.Item
                      color="red"
                      leftSection={<IconTrash size={16} />}
                      onClick={() => {
                        setRemoving(p);
                      }}
                    >
                      Remove entry
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              )}
            </Group>
          ))}
        </Stack>
      </Card>
      {editing && (
        <LogMeasurementModal
          type={type}
          opened
          patientId={patientId}
          observation={editing.observation}
          onClose={() => {
            setEditing(undefined);
          }}
          onSaved={() => {
            setReload((k) => k + 1);
          }}
        />
      )}
      {removing && (
        <ConfirmRemoveModal
          title={`Remove this ${type.label.toLowerCase()} entry?`}
          busy={removeBusy}
          onConfirm={() => void markMistake(removing)}
          onClose={() => {
            setRemoving(undefined);
          }}
        >
          {`${describe(removing)} will come off the list and the chart.`}
        </ConfirmRemoveModal>
      )}
    </SimpleGrid>
  );
}
