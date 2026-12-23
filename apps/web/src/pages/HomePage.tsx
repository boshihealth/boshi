import {
  Alert,
  Avatar,
  Button,
  Card,
  Container,
  Group,
  Loader,
  Modal,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import type { Patient } from '@medplum/fhirtypes';
import { useEffect, useState } from 'react';
import {
  ageInYears,
  buildMemberPatient,
  emptyMember,
  memberDisplayName,
  validateMember,
  type MemberInput,
} from '../household.ts';
import { MemberFields } from './MemberFields.tsx';

/** The family home: everyone in the household, and a way to add someone. */
export function HomePage() {
  const medplum = useMedplum();
  const [members, setMembers] = useState<Patient[]>();
  const [loadError, setLoadError] = useState<string>();
  const [adding, setAdding] = useState(false);

  // Bumped to reload the list, e.g. after adding a member.
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    medplum
      .searchResources('Patient', { _count: '100' }, { cache: 'no-cache' })
      .then((results) => {
        if (!cancelled) {
          setMembers(
            [...results].sort((a, b) => memberDisplayName(a).localeCompare(memberDisplayName(b))),
          );
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Could not load your family.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, refreshKey]);

  return (
    <Container size="md" py="lg">
      <Stack>
        <Group justify="space-between">
          <div>
            <Title order={2}>{medplum.getProject()?.name ?? 'Your family'}</Title>
            <Text c="dimmed">Everyone's health, in one place.</Text>
          </div>
          <Button variant="subtle" onClick={() => void medplum.signOut()}>
            Sign out
          </Button>
        </Group>
        {loadError && <Alert color="red">{loadError}</Alert>}
        {!members && !loadError && <Loader />}
        {members && (
          <SimpleGrid cols={{ base: 1, xs: 2, sm: 3 }}>
            {members.map((patient) => (
              <MemberCard key={patient.id} patient={patient} />
            ))}
          </SimpleGrid>
        )}
        <Group>
          <Button
            onClick={() => {
              setAdding(true);
            }}
          >
            Add a family member
          </Button>
        </Group>
      </Stack>
      <AddMemberModal
        opened={adding}
        onClose={() => {
          setAdding(false);
        }}
        onAdded={() => {
          setAdding(false);
          setRefreshKey((k) => k + 1);
        }}
      />
    </Container>
  );
}

function MemberCard({ patient }: { patient: Patient }) {
  const name = memberDisplayName(patient);
  const age = ageInYears(patient.birthDate);
  return (
    <Card withBorder>
      <Group>
        <Avatar color="grape" radius="xl">
          {name.charAt(0)}
        </Avatar>
        <div>
          <Text fw={600}>{name}</Text>
          <Text size="sm" c="dimmed">
            {age === undefined ? 'Birth date not added' : `${String(age)} years old`}
          </Text>
        </div>
      </Group>
    </Card>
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
