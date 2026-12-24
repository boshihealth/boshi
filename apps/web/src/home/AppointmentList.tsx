import { Badge, Button, Card, Group, Stack, Text } from '@mantine/core';
import type { Appointment } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { IconCalendarPlus, IconClock, IconMapPin } from '@tabler/icons-react';
import { useState } from 'react';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';
import {
  appointmentPatientId,
  appointmentPlace,
  appointmentProvider,
  appointmentTitle,
  upcoming,
} from './appointments.ts';
import { daysFromToday, formatDay, formatTime } from './dates.ts';
import { MemberAvatar } from './MemberAvatar.tsx';
import { SectionTitle } from './SectionTitle.tsx';
import { loadPastAppointments } from './useHomeData.ts';
import { cardButtonStyle } from './styles.ts';

interface AppointmentListProps {
  appointments: readonly Appointment[];
  onAdd: () => void;
  onOpen: (appointment: Appointment) => void;
}

/** Upcoming appointments across the family, soonest first; past ones on request. */
export function AppointmentList({ appointments, onAdd, onOpen }: AppointmentListProps) {
  const medplum = useMedplum();
  const list = upcoming(appointments);
  const [past, setPast] = useState<Appointment[]>();
  const [loadingPast, setLoadingPast] = useState(false);

  async function showPast() {
    setLoadingPast(true);
    try {
      const now = Date.now();
      setPast(
        (await loadPastAppointments(medplum)).filter(
          (a) => Date.parse(a.end ?? a.start ?? '') < now,
        ),
      );
    } finally {
      setLoadingPast(false);
    }
  }

  return (
    <Stack gap="sm">
      <SectionTitle
        title="Upcoming appointments"
        aside={list.length > 0 ? `${String(list.length)} scheduled` : undefined}
      />
      {list.length === 0 && (
        <Card>
          <Text c="dimmed" size="sm">
            No appointments coming up. Add one so everyone knows what's next.
          </Text>
        </Card>
      )}
      {list.map((a) => (
        <AppointmentCard key={a.id} appointment={a} onOpen={onOpen} />
      ))}
      <Group gap="sm">
        <Button
          variant="light"
          radius="xl"
          leftSection={<IconCalendarPlus size={18} />}
          onClick={onAdd}
        >
          Add appointment
        </Button>
        {!past && (
          <Button
            variant="subtle"
            radius="xl"
            loading={loadingPast}
            onClick={() => void showPast()}
          >
            Show past appointments
          </Button>
        )}
      </Group>
      {past && (
        <Stack gap="sm" mt="sm">
          <Text size="sm" fw={600} c="dimmed">
            Past appointments
          </Text>
          {past.length === 0 && (
            <Text size="sm" c="dimmed">
              No past appointments.
            </Text>
          )}
          {past.map((a) => (
            <AppointmentCard key={a.id} appointment={a} onOpen={onOpen} past />
          ))}
        </Stack>
      )}
    </Stack>
  );
}

function AppointmentCard({
  appointment,
  onOpen,
  past = false,
}: {
  appointment: Appointment;
  onOpen: (appointment: Appointment) => void;
  past?: boolean;
}) {
  const { members } = useMembers();
  const patient = members?.find((m) => m.id === appointmentPatientId(appointment));
  const start = new Date(appointment.start ?? '');
  const days = daysFromToday(start);
  const who = [patient ? memberDisplayName(patient) : undefined, appointmentProvider(appointment)]
    .filter(Boolean)
    .join(' · ');
  const place = appointmentPlace(appointment);
  const title = appointmentTitle(appointment);

  return (
    <Card
      component="button"
      onClick={() => {
        onOpen(appointment);
      }}
      aria-label={`${title}, ${formatDay(start)} at ${formatTime(start)}. Change`}
      style={{ ...cardButtonStyle, opacity: past ? 0.75 : 1 }}
    >
      <Group wrap="nowrap" align="flex-start" gap="md">
        <MemberAvatar patient={patient} size={44} />
        <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
          <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
            <Text fw={600} size="lg" lh={1.3}>
              {title}
            </Text>
            <Badge color={!past && days <= 1 ? 'plum' : 'bark'} tt="none" style={{ flexShrink: 0 }}>
              {formatDay(start)}
            </Badge>
          </Group>
          {who && (
            <Text size="sm" c="dimmed">
              {who}
            </Text>
          )}
          <Group gap="md" mt={2}>
            <Group gap={4} wrap="nowrap">
              <IconClock size={16} stroke={1.75} />
              <Text size="sm" fw={600}>
                {formatTime(start)}
              </Text>
            </Group>
            {place && (
              <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
                <IconMapPin size={16} stroke={1.75} />
                <Text size="sm" truncate>
                  {place}
                </Text>
              </Group>
            )}
          </Group>
        </Stack>
      </Group>
    </Card>
  );
}
