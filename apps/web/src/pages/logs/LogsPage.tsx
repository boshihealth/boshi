import { Button, Menu, Stack, Title } from '@mantine/core';
import { IconChevronDown, IconPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { DateRangeFilter } from '../../components/DateRangeFilter.tsx';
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

/** One member's lab results, and their measurements over time (weight for now). */
export function LogsPage() {
  const member = useCurrentMember();
  const patientId = member.id ?? '';
  const [logging, setLogging] = useState<MeasurementType>();
  const [refreshKey, setRefreshKey] = useState(0);
  // Units picked on this page; anything not picked yet uses this device's saved preference.
  const [units, setUnits] = useState<Record<string, string>>({});

  // Back to any time for another member, like the search and what is open below.
  const [filter, setFilter] = useState({ patientId, dates: ANY_TIME });
  const filterDates = filter.patientId === patientId ? filter.dates : ANY_TIME;
  const dates = dateRangeOf(filterDates);
  const clearDates = () => {
    setFilter({ patientId, dates: ANY_TIME });
  };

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
      <DateRangeFilter
        value={filterDates}
        onChange={(chosen) => {
          setFilter({ patientId, dates: chosen });
        }}
      />
      <Stack component="section" aria-label="Labs">
        <Title order={2}>Labs</Title>
        <LabsSection key={patientId} memberId={patientId} dates={dates} onClearDates={clearDates} />
      </Stack>
      <Stack component="section" aria-label="Logs">
        <Title order={2}>Logs</Title>
        {MEASUREMENT_TYPES.map((t) => (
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
