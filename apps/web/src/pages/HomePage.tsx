import { Alert, Anchor, Grid, Loader, Stack, Text } from '@mantine/core';
import type { Appointment, Task } from '@medplum/fhirtypes';
import { useMedplum, useMedplumProfile } from '@medplum/react-hooks';
import { useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader.tsx';
import { AppointmentList } from '../home/AppointmentList.tsx';
import { AppointmentModal } from '../home/AppointmentModal.tsx';
import { LogVisitModal } from '../home/LogVisitModal.tsx';
import { PortalUpdates } from '../home/PortalUpdates.tsx';
import { QuickLog } from '../home/QuickLog.tsx';
import { ReminderList } from '../home/ReminderList.tsx';
import { ReminderModal } from '../home/ReminderModal.tsx';
import { greeting, weekSummary } from '../home/summary.ts';
import { useHomeData } from '../home/useHomeData.ts';
import { LogMeasurementModal } from '../logs/LogMeasurementModal.tsx';
import type { MeasurementType } from '../logs/measurements.ts';
import { useMembers } from '../members/MembersContext.tsx';
import { needsThisIsMe } from '../people/people.ts';

type Editing =
  | { kind: 'appointment'; appointment?: Appointment }
  | { kind: 'reminder'; reminder?: Task }
  | { kind: 'measurement'; type: MeasurementType }
  | { kind: 'visit' };

/**
 * The family home, the only page about everyone: what's coming up (appointments and reminders,
 * entered by hand) and shortcuts to log things. The family itself is in Settings and the switcher.
 */
export function HomePage() {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  const { members, error: membersError } = useMembers();
  // Home is about everyone, so forms ask who each entry is for; with one member there's no choice.
  const onlyMemberId = members?.length === 1 ? members[0]?.id : undefined;
  const { data, error, reload } = useHomeData();
  const [editing, setEditing] = useState<Editing>();
  const close = () => {
    setEditing(undefined);
  };

  // A login that isn't linked to a family member yet only has the name Medplum gave it.
  const unlinked = needsThisIsMe(medplum);
  const firstName = unlinked ? undefined : profile?.name?.[0]?.given?.[0];
  const household = medplum.getProject()?.name;

  return (
    <Stack gap="xl">
      <PageHeader
        eyebrow={household}
        title={`${greeting()}${firstName ? `, ${firstName}` : ''}`}
        description={data ? weekSummary(data.appointments, data.reminders) : undefined}
      />
      {(error ?? membersError) && <Alert color="red">{error ?? membersError}</Alert>}

      {unlinked && (
        <Alert title="Which family member are you?">
          <Text size="sm">Your login isn’t linked to anyone in the family yet.</Text>
          <Anchor component={Link} to="/settings" size="sm">
            Choose yourself in Settings, under Users
          </Anchor>
        </Alert>
      )}
      <PortalUpdates />
      <QuickLog
        onLog={(type) => {
          setEditing({ kind: 'measurement', type });
        }}
        onAddAppointment={() => {
          setEditing({ kind: 'appointment' });
        }}
        onAddReminder={() => {
          setEditing({ kind: 'reminder' });
        }}
        onLogVisit={() => {
          setEditing({ kind: 'visit' });
        }}
      />

      {!data && !error ? (
        <Loader />
      ) : (
        <Grid gutter="xl">
          <Grid.Col span={{ base: 12, md: 7 }}>
            <AppointmentList
              appointments={data?.appointments ?? []}
              onAdd={() => {
                setEditing({ kind: 'appointment' });
              }}
              onOpen={(appointment) => {
                setEditing({ kind: 'appointment', appointment });
              }}
            />
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 5 }}>
            <ReminderList
              reminders={data?.reminders ?? []}
              onAdd={() => {
                setEditing({ kind: 'reminder' });
              }}
              onOpen={(reminder) => {
                setEditing({ kind: 'reminder', reminder });
              }}
              onChanged={reload}
            />
          </Grid.Col>
        </Grid>
      )}

      <AppointmentModal
        opened={editing?.kind === 'appointment'}
        appointment={editing?.kind === 'appointment' ? editing.appointment : undefined}
        practitioners={data?.practitioners ?? []}
        defaultPatientId={onlyMemberId}
        onClose={close}
        onSaved={reload}
      />
      <ReminderModal
        opened={editing?.kind === 'reminder'}
        reminder={editing?.kind === 'reminder' ? editing.reminder : undefined}
        defaultPatientId={onlyMemberId}
        onClose={close}
        onSaved={reload}
      />
      {editing?.kind === 'measurement' && (
        <LogMeasurementModal
          type={editing.type}
          opened
          defaultPatientId={onlyMemberId}
          onClose={close}
        />
      )}
      {editing?.kind === 'visit' && (
        <LogVisitModal defaultPatientId={onlyMemberId} onClose={close} />
      )}
    </Stack>
  );
}
