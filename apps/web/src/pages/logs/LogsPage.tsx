import { Button, Menu, Stack, Title } from '@mantine/core';
import { IconChevronDown, IconPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { ListFilters } from '../../components/ListFilters.tsx';
import { PageHeader } from '../../components/PageHeader.tsx';
import { memberDisplayName } from '../../household.ts';
import { LabsSection } from '../../logs/LabsSection.tsx';
import { LogMeasurementModal } from '../../logs/LogMeasurementModal.tsx';
import { MeasurementSection } from '../../logs/MeasurementSection.tsx';
import {
  MEASUREMENT_TYPES,
  readPreferredUnit,
  storePreferredUnit,
  type MeasurementType,
} from '../../logs/measurements.ts';
import { ANY_TIME, dateRangeOf } from '../../member/date-filter.ts';
import { useCurrentMember } from '../../members/MemberRoute.tsx';

/** One member's lab tests and their own measurements (weight for now), as charts over time. */
export function LogsPage() {
  const member = useCurrentMember();
  const patientId = member.id ?? '';
  const [logging, setLogging] = useState<MeasurementType>();
  const [refreshKey, setRefreshKey] = useState(0);
  // Units picked on this page; anything not picked yet uses this device's saved preference.
  const [units, setUnits] = useState<Record<string, string>>({});

  // Starts over for another member, like what is open below.
  const [chosen, setChosen] = useState({ patientId, query: '', dates: ANY_TIME });
  const filter =
    chosen.patientId === patientId ? chosen : { patientId, query: '', dates: ANY_TIME };
  const { query } = filter;
  const dates = dateRangeOf(filter.dates);
  const clearDates = () => {
    setChosen({ ...filter, dates: ANY_TIME });
  };
  // The search covers the logs by name, like "weight".
  const words = query.trim().toLowerCase();
  const logs = MEASUREMENT_TYPES.filter((t) => t.label.toLowerCase().includes(words));

  return (
    <Stack gap="xl">
      <PageHeader
        eyebrow="Over time"
        title="Labs & Logs"
        description={memberDisplayName(member)}
        action={
          <Menu position="bottom-end" radius="lg" shadow="sm" width={200}>
            <Menu.Target>
              <Button
                radius="xl"
                leftSection={<IconPlus size={18} />}
                rightSection={<IconChevronDown size={16} />}
              >
                Log data
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {MEASUREMENT_TYPES.map((t) => (
                <Menu.Item
                  key={t.id}
                  onClick={() => {
                    setLogging(t);
                  }}
                >
                  {t.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        }
      />
      <ListFilters
        label="Search labs and logs"
        placeholder="Search tests or logs…"
        query={query}
        onQueryChange={(q) => {
          setChosen({ ...filter, query: q });
        }}
        dates={filter.dates}
        onDatesChange={(d) => {
          setChosen({ ...filter, dates: d });
        }}
      />
      <Stack component="section" aria-label="Labs">
        <Title order={2}>Labs</Title>
        <LabsSection
          key={patientId}
          memberId={patientId}
          query={query}
          dates={dates}
          onClearDates={clearDates}
        />
      </Stack>
      {logs.length > 0 && (
        <Stack component="section" aria-label="Logs">
          <Title order={2}>Logs</Title>
          {logs.map((t) => (
            <MeasurementSection
              key={`${t.id}-${patientId}`}
              type={t}
              patientId={patientId}
              refreshKey={refreshKey}
              dates={dates}
              onClearDates={clearDates}
              unit={units[t.id] ?? readPreferredUnit(t)}
              onUnitChange={(u) => {
                storePreferredUnit(t, u);
                setUnits((prev) => ({ ...prev, [t.id]: u }));
              }}
              onLog={() => {
                setLogging(t);
              }}
            />
          ))}
        </Stack>
      )}
      {logging && (
        <LogMeasurementModal
          type={logging}
          opened
          patientId={patientId}
          onClose={() => {
            setLogging(undefined);
          }}
          onSaved={() => {
            // The form may have switched units; show the list in the one just used.
            setUnits({});
            setRefreshKey((k) => k + 1);
          }}
        />
      )}
    </Stack>
  );
}
