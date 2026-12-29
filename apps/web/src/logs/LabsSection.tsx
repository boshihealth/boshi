import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  SimpleGrid,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { DateFilterNotice } from '../components/DateRangeFilter.tsx';
import { filterByDate, type DateRange } from '../member/date-filter.ts';
import { formatRecordDate } from '../member/records.ts';
import { LabResultModal } from './LabResultModal.tsx';
import { LabBadges } from './LabRows.tsx';
import { labChart, labTests, searchTests, type LabChart, type LabTest } from './labs.ts';
import { LabTrend } from './LabTrend.tsx';
import { useLabs } from './useLabs.ts';

/** How many tests to show at first. */
const FIRST_FEW = 12;

/**
 * One member's lab tests that are measured in numbers, such as glucose, each with its own chart
 * over time. The reports they came in are on Documents. Mount with a `key` per member.
 */
export function LabsSection({
  memberId,
  query,
  dates,
  onClearDates,
}: {
  memberId: string;
  /** The page's search: only tests with a match. */
  query: string;
  /** Only results from these days. A test that is opened still shows all of its results. */
  dates?: DateRange | undefined;
  onClearDates: () => void;
}) {
  const labs = useLabs(memberId);
  const tests = useMemo(() => (labs.status === 'ready' ? labTests(labs.observations) : []), [labs]);
  const [showAll, setShowAll] = useState(false);
  const [openId, setOpenId] = useState<string>();

  if (labs.status === 'loading') {
    return <Loader aria-label="Loading lab results" />;
  }
  if (labs.status === 'error') {
    return (
      <Alert color="red">
        We couldn't load the lab results. Check your connection and try again.
      </Alert>
    );
  }
  if (tests.length === 0) {
    return (
      <Card>
        <Text c="dimmed">
          No lab measurements yet. Tests with numbers, like glucose or cholesterol, come in from a
          patient portal, which a household admin can connect in Settings. Whole lab reports are
          under Documents, where you can also upload a paper or PDF one.
        </Text>
      </Card>
    );
  }

  const searching = query.trim() !== '';
  const matching = searchTests(tests, query).map((test) => ({
    test,
    inDates: filterByDate(test.results, dates, (r) => r.date),
  }));
  const undated = matching.reduce((sum, { inDates }) => sum + inDates.undated, 0);
  const found = matching
    .filter(({ inDates }) => inDates.shown.length > 0)
    .map(({ test, inDates }) => ({
      test: { ...test, results: inDates.shown },
      chart: labChart(inDates.shown),
    }))
    // Tests with a chart first; each part stays in order of name.
    .sort((a, b) => Number(!a.chart) - Number(!b.chart));
  const shown = showAll ? found : found.slice(0, FIRST_FEW);
  const open = tests.find((t) => t.id === openId);

  return (
    <Stack>
      {dates ? (
        <DateFilterNotice
          empty={
            found.length > 0
              ? undefined
              : searching
                ? `No lab results match "${query.trim()}" and these dates.`
                : 'No lab results match these dates.'
          }
          undated={
            undated > 0
              ? `${String(undated)} lab ${undated === 1 ? 'result' : 'results'}`
              : undefined
          }
          onClear={onClearDates}
        />
      ) : (
        found.length === 0 && <Text c="dimmed">No lab results match "{query.trim()}".</Text>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2, xl: 3 }} spacing="md">
        {shown.map(({ test, chart }) => (
          <TestCard
            key={test.id}
            test={test}
            chart={chart}
            onOpen={() => {
              setOpenId(test.id);
            }}
          />
        ))}
      </SimpleGrid>
      {found.length > FIRST_FEW && (
        <Button
          variant="default"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => {
            setShowAll(!showAll);
          }}
        >
          {showAll ? 'Show fewer tests' : `Show all ${String(found.length)} tests`}
        </Button>
      )}
      {open && (
        <LabResultModal
          history={open.results}
          allDates={dates !== undefined}
          onClose={() => {
            setOpenId(undefined);
          }}
        />
      )}
    </Stack>
  );
}

/** One test: its newest result, and its chart once there are two numbers to compare. */
function TestCard({
  test,
  chart,
  onOpen,
}: {
  test: LabTest;
  chart: LabChart | undefined;
  onOpen: () => void;
}) {
  const [latest] = test.results;
  if (!latest) {
    return null;
  }
  const count = test.results.length;
  return (
    <Card component="section" aria-label={test.name} padding="md">
      <Stack gap="sm">
        {/* The chart is left out of the button, so it can be touched to read a point. */}
        <UnstyledButton onClick={onOpen} aria-label={`${test.name}, all results`}>
          <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
            <Title order={3} fz="md" style={{ overflowWrap: 'anywhere' }}>
              {test.name}
            </Title>
            <IconChevronRight size={18} aria-hidden style={{ flexShrink: 0, marginTop: 3 }} />
          </Group>
          {test.fullName && (
            <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              {test.fullName}
            </Text>
          )}
          <Group gap="xs" mt={4}>
            <Text
              fw={600}
              size="lg"
              style={{ fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}
            >
              {latest.value}
            </Text>
            <LabBadges result={latest} />
          </Group>
          <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            {[
              formatRecordDate(latest.date) ?? 'No date',
              latest.range && `Lab's normal range: ${latest.range}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </UnstyledButton>
        {chart ? (
          <LabTrend chart={chart} height={140} />
        ) : (
          <Text size="xs" c="dimmed">
            {count === 1
              ? 'One result so far. A chart appears with the next one.'
              : `${String(count)} results, not enough exact numbers in one unit for a chart.`}
          </Text>
        )}
      </Stack>
    </Card>
  );
}
