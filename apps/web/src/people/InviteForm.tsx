import {
  Alert,
  Button,
  Checkbox,
  Grid,
  Group,
  NativeSelect,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import type { Patient } from '@medplum/fhirtypes';
import { useState, type SyntheticEvent } from 'react';
import { emptyMember, memberDisplayName, validateMember, type MemberInput } from '../household.ts';
import { MemberFields } from '../pages/MemberFields.tsx';
import { invitePerson, validateInvite, type InviteInput, type InviteLink } from './people.ts';
import { SharingFields } from './SharingFields.tsx';
import type { Sharing, SharingPolicies } from './sharing.ts';

const NEW_MEMBER = 'new';

interface InviteFormProps {
  /** Everyone in the family. */
  patients: readonly Patient[];
  /** Members who already have a login, so are not offered again. */
  takenPatientIds: readonly string[];
  policies: SharingPolicies;
  onCancel: () => void;
  onInvited: (link: InviteLink, firstName: string) => void;
}

/** Invite a parent: who they are in the family, their email, and what they can see. */
export function InviteForm({
  patients,
  takenPatientIds,
  policies,
  onCancel,
  onInvited,
}: InviteFormProps) {
  const medplum = useMedplum();
  const available = patients.filter((p) => !takenPatientIds.includes(p.id ?? ''));
  // Nobody is picked at first, so a parent can't invite the wrong member by accident.
  const [choice, setChoice] = useState(available.length > 0 ? '' : NEW_MEMBER);
  const [names, setNames] = useState(() => namesOf(undefined));
  const [newMember, setNewMember] = useState<MemberInput>(emptyMember());
  const [email, setEmail] = useState('');
  const [admin, setAdmin] = useState(false);
  const [sharing, setSharing] = useState<Sharing>({ kind: 'everyone' });
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  const isNew = choice === NEW_MEMBER;
  const input: InviteInput = {
    firstName: isNew ? newMember.firstName : names.firstName,
    lastName: isNew ? newMember.lastName : names.lastName,
    email,
    member: isNew
      ? { kind: 'new', birthDate: newMember.birthDate }
      : { kind: 'existing', patientId: choice },
    admin,
    sharing,
  };
  const error = (isNew ? validateMember(newMember) : undefined) ?? validateInvite(input);
  const firstName = input.firstName.trim() || 'they';

  async function handleSubmit(event: SyntheticEvent) {
    event.preventDefault();
    if (error) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setFailure(undefined);
    try {
      const { link } = await invitePerson(medplum, input, policies);
      onInvited(link, input.firstName.trim());
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'The invite did not go through.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate>
      <Stack>
        <Text size="sm" c="dimmed">
          You’ll get a link to send them. Nothing is emailed.
        </Text>
        <NativeSelect
          label="Who are you inviting?"
          description="Pick them from your family, or add them."
          value={choice}
          data={[
            { value: '', label: 'Choose…', disabled: true },
            ...available.map((p) => ({ value: p.id ?? '', label: memberDisplayName(p) })),
            { value: NEW_MEMBER, label: 'Someone new (add them to the family)' },
          ]}
          onChange={(e) => {
            const value = e.currentTarget.value;
            setChoice(value);
            setNames(namesOf(available.find((p) => p.id === value)));
          }}
        />
        {isNew ? (
          <MemberFields value={newMember} onChange={setNewMember} />
        ) : !choice ? null : (
          <Grid gutter="sm">
            <Grid.Col span={6}>
              <TextInput
                label="First name"
                withAsterisk
                value={names.firstName}
                onChange={(e) => {
                  setNames({ ...names, firstName: e.currentTarget.value });
                }}
              />
            </Grid.Col>
            <Grid.Col span={6}>
              <TextInput
                label="Last name"
                withAsterisk
                value={names.lastName}
                onChange={(e) => {
                  setNames({ ...names, lastName: e.currentTarget.value });
                }}
              />
            </Grid.Col>
          </Grid>
        )}
        <TextInput
          label="Their email"
          description="They sign in with it."
          type="email"
          inputMode="email"
          autoComplete="off"
          withAsterisk
          value={email}
          onChange={(e) => {
            setEmail(e.currentTarget.value);
          }}
        />
        <Checkbox
          label="Make them an admin"
          description="Admins can invite people and choose who sees what. Admins see everyone."
          checked={admin}
          onChange={(e) => {
            setAdmin(e.currentTarget.checked);
          }}
        />
        {!admin && (
          <SharingFields
            patients={patients}
            value={sharing}
            onChange={setSharing}
            ownPatientId={isNew || !choice ? undefined : choice}
            name={firstName}
          />
        )}
        {showErrors && error && <Alert color="red">{error}</Alert>}
        {failure && <Alert color="red">{failure}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Create invite link
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function namesOf(patient: Patient | undefined): { firstName: string; lastName: string } {
  const name = patient?.name?.[0];
  return { firstName: name?.given?.join(' ') ?? '', lastName: name?.family ?? '' };
}
