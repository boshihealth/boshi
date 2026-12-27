import {
  Accordion,
  Alert,
  Button,
  Card,
  CloseButton,
  Group,
  Loader,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { DateFilterNotice } from '../components/DateRangeFilter.tsx';
import { filterByDate, type DateRange } from '../member/date-filter.ts';
import { formatRecordDate } from '../member/records.ts';
import { surfaces } from '../theme.ts';
import { LabResultModal } from './LabResultModal.tsx';
import { LabRows } from './LabRows.tsx';
import { countText, labPanels, searchPanels, testHistory } from './labs.ts';
import { useLabs } from './useLabs.ts';

/** How many reports to show at first, and how many more each time. */
const PAGE = 10;

/** One member's lab results, by report, newest first. Mount with a `key` per member. */
export function LabsSection({
  memberId,
  dates,
  onClearDates,
}: {
  memberId: string;
  /** Only reports from these days. A single test over time still shows all of its results. */
  dates?: DateRange | undefined;
  onClearDates: () => void;
}) {
  const labs = useLabs(memberId);
  const panels = useMemo(
    () => (labs.status === 'ready' ? labPanels(labs.reports, labs.observations) : []),
    [labs],
  );
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  // Undefined until something is opened or closed: the newest report starts open.
  const [opened, setOpened] = useState<string[]>();
  const [test, setTest] = useState<string>();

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
  if (panels.length === 0) {
    return (
      <Card>
        <Text c="dimmed">
          No lab results yet. They come in from a patient portal, which a household admin can
          connect in Settings. You can upload a paper or PDF lab report under Documents.
        </Text>
      </Card>
    );
  }

  const searching = query.trim() !== '';
  const { shown: found, undated } = filterByDate(searchPanels(panels, query), dates, (p) => p.date);
  const shown = found.slice(0, limit);
  const newest = found[0]?.id;
  // A search opens what it finds, so the matching tests show right away.
  const open = searching ? shown.map((p) => p.id) : (opened ?? (newest ? [newest] : []));

  return (
    <Stack>
      {panels.length > 1 && (
        <TextInput
          aria-label="Search lab results"
          placeholder="Search tests, like cholesterol…"
          leftSection={<IconSearch size={18} />}
          radius="xl"
          size="md"
          maw={480}
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setLimit(PAGE);
          }}
          rightSection={
            query ? (
              <CloseButton
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                }}
              />
            ) : undefined
          }
        />
      )}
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
              ? `${String(undated)} lab ${undated === 1 ? 'report' : 'reports'}`
              : undefined
          }
          onClear={onClearDates}
        />
      ) : (
        found.length === 0 && <Text c="dimmed">No lab results match "{query.trim()}".</Text>
      )}
      <Accordion
        multiple
        variant="separated"
        radius="lg"
        styles={{ item: { background: surfaces.card, borderColor: surfaces.border } }}
        value={open}
        onChange={(ids) => {
          if (!searching) {
            setOpened(ids);
          }
        }}
      >
        {shown.map((panel) => (
          <Accordion.Item key={panel.id} value={panel.id}>
            <Accordion.Control>
              <Group justify="space-between" gap="xs" pr="xs">
                <Text fw={600} style={{ overflowWrap: 'anywhere' }}>
                  {panel.title}
                </Text>
                <Text size="sm" fw={600}>
                  {formatRecordDate(panel.date) ?? 'No date'}
                </Text>
              </Group>
              <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                {[countText(panel.results), ...panel.from].join(' · ')}
              </Text>
            </Accordion.Control>
            <Accordion.Panel>
              <LabRows
                results={panel.results}
                onOpen={(result) => {
                  setTest(result.test);
                }}
              />
              {panel.conclusion && (
                <Text size="sm" mt="sm" style={{ whiteSpace: 'pre-wrap' }}>
                  <strong>Conclusion:</strong> {panel.conclusion}
                </Text>
              )}
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>
      {found.length > limit && (
        <Button
          variant="default"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => {
            setLimit(limit + PAGE);
          }}
        >
          Show older lab results
        </Button>
      )}
      {test !== undefined && (
        <LabResultModal
          history={testHistory(panels, test)}
          allDates={dates !== undefined}
          onClose={() => {
            setTest(undefined);
          }}
        />
      )}
    </Stack>
  );
}
