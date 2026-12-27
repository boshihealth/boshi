import {
  Alert,
  Anchor,
  Button,
  Card,
  Grid,
  Group,
  Loader,
  SimpleGrid,
  Stack,
  Text,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { Appointment, Task } from '@medplum/fhirtypes';
import { useMedplum, useMedplumProfile } from '@medplum/react-hooks';
import { IconUserPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Modal } from '../components/Popup.tsx';
import { PageHeader } from '../components/PageHeader.tsx';
import { AppointmentList } from '../home/AppointmentList.tsx';
import { AppointmentModal } from '../home/AppointmentModal.tsx';
import { LogVisitModal } from '../home/LogVisitModal.tsx';
import { MemberAvatar } from '../home/MemberAvatar.tsx';
import { PortalUpdates } from '../home/PortalUpdates.tsx';
import { QuickLog } from '../home/QuickLog.tsx';
import { ReminderList } from '../home/ReminderList.tsx';
import { ReminderModal } from '../home/ReminderModal.tsx';
import { SectionTitle } from '../home/SectionTitle.tsx';
import { greeting, weekSummary } from '../home/summary.ts';
import { useHomeData } from '../home/useHomeData.ts';
import {
  ageInYears,
  buildMemberPatient,
  emptyMember,
  memberDisplayName,
  validateMember,
  type MemberInput,
} from '../household.ts';
import { LogMeasurementModal } from '../logs/LogMeasurementModal.tsx';
import type { MeasurementType } from '../logs/measurements.ts';
import { memberTabPath, useMembers } from '../members/MembersContext.tsx';
import { needsThisIsMe } from '../people/people.ts';
import { MemberFields } from './MemberFields.tsx';
import { cardButtonStyle } from '../home/styles.ts';
import { countUse } from '../settings/usage.ts';

type Editing =
  | { kind: 'appointment'; appointment?: Appointment }
  | { kind: 'reminder'; reminder?: Task }
  | { kind: 'measurement'; type: MeasurementType }
  | { kind: 'visit' }
  | { kind: 'member' };

/**
 * The family home, the only page about everyone: what's coming up (appointments and reminders,
 * entered by hand), shortcuts to log things, and the family itself.
 */
export function HomePage() {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  const { members, error: membersError, refresh } = useMembers();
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
            Choose yourself in Settings, under People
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
            <Stack gap="xl">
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
              <Stack gap="sm">
                <SectionTitle title="Your family" />
                {!members && !membersError && <Loader size="sm" />}
                {members && (
                  <SimpleGrid cols={{ base: 2, xs: 3, md: 2 }} spacing="sm">
                    {members.map((m) => {
                      const age = ageInYears(m.birthDate);
                      return (
                        <Card
                          key={m.id}
                          component={Link}
                          to={memberTabPath('summary', m.id)}
                          p="sm"
                        >
                          <Group gap="sm" wrap="nowrap">
                            <MemberAvatar patient={m} size={40} />
                            <div style={{ minWidth: 0 }}>
                              <Text fw={600} truncate>
                                {memberDisplayName(m)}
                              </Text>
                              <Text size="xs" c="dimmed">
                                {age === undefined ? 'Age not added' : `${String(age)} years old`}
                              </Text>
                            </div>
                          </Group>
                        </Card>
                      );
                    })}
                    <Card
                      component="button"
                      p="sm"
                      onClick={() => {
                        setEditing({ kind: 'member' });
                      }}
                      style={{ ...cardButtonStyle, borderStyle: 'dashed' }}
                    >
                      <Group gap="sm" wrap="nowrap" c="plum.7">
                        <IconUserPlus size={22} />
                        <Text fw={600} c="plum.7">
                          Add a family member
                        </Text>
                      </Group>
                    </Card>
                  </SimpleGrid>
                )}
              </Stack>
            </Stack>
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
      <AddMemberModal
        opened={editing?.kind === 'member'}
        onClose={close}
        onAdded={() => {
          close();
          refresh();
        }}
      />
    </Stack>
  );
}

interface AddMemberModalProps {
  opened: boolean;
  onClose: () => void;
  onAdded: () => void;
}

function AddMemberModal({ opened, onClose, onAdded }: AddMemberModalProps) {
  const medplum = useMedplum();
  const [member, setMember] = useState<MemberInput>(emptyMember());
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const error = validateMember(member);

  async function save() {
    if (error) {
      setShowError(true);
      return;
    }
    setBusy(true);
    try {
      await medplum.createResource(buildMemberPatient(member));
      countUse('add.family-member');
      notifications.show({ message: `${member.firstName.trim()} was added.` });
      setMember(emptyMember());
      setShowError(false);
      onAdded();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Could not add this member.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title="Add a family member">
      <Stack>
        <MemberFields value={member} onChange={setMember} error={showError ? error : undefined} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            Add
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
