import { Box, Group, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useMedplum } from '@medplum/react-hooks';
import { EarlierVersions } from '../components/EarlierVersions.tsx';
import { Modal } from '../components/Popup.tsx';
import { formatRecordDate } from '../member/records.ts';
import { changesOf, isWholeHistory, snapshotsOf, VERSION_LIMIT } from '../member/versions.ts';
import { surfaces } from '../theme.ts';
import { LabBadges } from './LabRows.tsx';
import { CORRECTED, labChart, labView, type LabResult } from './labs.ts';
import { TrendChart } from './TrendChart.tsx';

/** One lab test over time: a chart when there are numbers to compare, and every result. */
export function LabResultModal({
  history,
  allDates = false,
  onClose,
}: {
  /** Every result of the test, newest first. */
  history: readonly LabResult[];
  /** Say that this isn't limited to the dates chosen on the page. */
  allDates?: boolean;
  onClose: () => void;
}) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const loadChanges = async (id: string) => {
    const versions = await medplum.readHistory(
      'Observation',
      id,
      { count: VERSION_LIMIT },
      { cache: 'no-cache' },
    );
    return changesOf(snapshotsOf(versions), labView, isWholeHistory(versions));
  };
  const chart = labChart(history);
  const largest = Math.max(...(chart?.points.map((p) => Math.abs(p.value)) ?? [0]));

  return (
    <Modal opened onClose={onClose} title={history[0]?.name} fullScreen={phone} size="lg">
      <Stack>
        {allDates && (
          <Text size="sm" c="dimmed">
            This shows every date, not only the ones you chose.
          </Text>
        )}
        {chart && (
          <div>
            <TrendChart
              points={chart.points}
              unitLabel={chart.unit}
              decimals={chart.decimals}
              color="var(--mantine-color-bark-7)"
              // Lab values can be tiny, so the scale follows them rather than whole numbers.
              minSpan={Math.max(largest / 10, 10 ** -chart.decimals)}
              dateOnly
            />
            {chart.leftOut > 0 && (
              <Text size="xs" c="dimmed" mt="xs">
                {chart.leftOut === 1 ? '1 result is' : `${String(chart.leftOut)} results are`} not
                on the chart, because {chart.leftOut === 1 ? 'it isn’t' : 'they aren’t'} an exact
                number in the same unit.
              </Text>
            )}
          </div>
        )}
        <Stack component="ul" gap={0} p={0} m={0} style={{ listStyle: 'none' }}>
          {history.map((r) => (
            <Box
              component="li"
              key={r.id}
              py="sm"
              style={{ borderTop: `1px solid ${surfaces.border}` }}
            >
              <Group justify="space-between" align="baseline" gap="xs">
                <Group gap="xs">
                  <Text
                    fw={600}
                    style={{ fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}
                  >
                    {r.value}
                  </Text>
                  <LabBadges result={r} />
                </Group>
                <Text size="sm" fw={600}>
                  {formatRecordDate(r.date) ?? 'No date'}
                </Text>
              </Group>
              <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                {[r.range && `Lab's normal range: ${r.range}`, r.source]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              {r.note && (
                <Text size="sm" mt={4} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {r.note}
                </Text>
              )}
              {r.status === CORRECTED && r.id && (
                <Box mt="xs">
                  <EarlierVersions load={() => loadChanges(r.id)} />
                </Box>
              )}
            </Box>
          ))}
        </Stack>
        <Text size="xs" c="dimmed">
          “High”, “Low” and the normal ranges are the lab's own. Labs differ, so ask your doctor
          what a result means.
        </Text>
      </Stack>
    </Modal>
  );
}
