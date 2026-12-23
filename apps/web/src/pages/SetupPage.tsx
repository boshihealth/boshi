import {
  Alert,
  Button,
  Center,
  CloseButton,
  Group,
  List,
  Paper,
  PasswordInput,
  Stack,
  Stepper,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import type { User } from '@medplum/fhirtypes';
import { useState } from 'react';
import type { Credentials } from '../auth.ts';
import {
  emptyMember,
  formatBirthDate,
  validateHouseholdName,
  validateMember,
  type MemberInput,
} from '../household.ts';
import { runSetup, type SetupStep } from '../setup.ts';
import { MemberFields } from './MemberFields.tsx';

const stepLabels: Record<SetupStep, string> = {
  household: 'Creating your household…',
  switch: 'Opening your household…',
  members: 'Adding family members…',
};

interface SetupPageProps {
  /** The admin's sign-in, kept from the sign-in page; undefined after a reload. */
  credentials: Credentials | undefined;
  onDone: () => void;
}

/** First-run setup: shown to the server admin when no household exists yet. */
export function SetupPage({ credentials, onDone }: SetupPageProps) {
  const medplum = useMedplum();
  const [active, setActive] = useState(0);
  const [householdName, setHouseholdName] = useState('');
  const [members, setMembers] = useState<MemberInput[]>([emptyMember()]);
  const [password, setPassword] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [progress, setProgress] = useState<SetupStep>();
  const [error, setError] = useState<string>();

  const nameError = validateHouseholdName(householdName);
  const memberErrors = members.map((m) => validateMember(m));
  const membersValid = memberErrors.every((e) => e === undefined);

  function next() {
    const valid = active === 0 ? !nameError : membersValid;
    setShowErrors(!valid);
    if (valid) {
      setActive((s) => s + 1);
    }
  }

  async function finish() {
    setError(undefined);
    try {
      let signInAs = credentials;
      if (!signInAs) {
        const me = await medplum.get<{ user: User }>('auth/me');
        signInAs = { email: me.user.email ?? '', password };
      }
      await runSetup(medplum, signInAs, { householdName, members }, setProgress);
      onDone();
      // Signing in to the new household re-renders the app on the family home.
    } catch (err) {
      setProgress(undefined);
      setError(err instanceof Error ? err.message : 'Setup failed. Please try again.');
    }
  }

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder shadow="sm" p="xl" w="100%" maw={640}>
        <Stack>
          <div>
            <Title order={2}>Welcome to Boshi Health</Title>
            <Text c="dimmed">Let's set up your family's health record. It takes a minute.</Text>
          </div>
          <Stepper active={active} size="sm">
            <Stepper.Step label="Household">
              <TextInput
                mt="md"
                label="What should we call your household?"
                placeholder="The Shen family"
                value={householdName}
                error={showErrors ? nameError : undefined}
                onChange={(e) => {
                  setHouseholdName(e.currentTarget.value);
                }}
              />
            </Stepper.Step>
            <Stepper.Step label="Family members">
              <Stack mt="md">
                <Text size="sm" c="dimmed">
                  Add everyone whose health you'll keep track of, including yourself. You can add
                  more later.
                </Text>
                {members.map((member, i) => (
                  <Group key={i} align="flex-start" wrap="nowrap" gap="xs">
                    <MemberFields
                      value={member}
                      error={showErrors ? memberErrors[i] : undefined}
                      onChange={(value) => {
                        setMembers(members.map((m, j) => (j === i ? value : m)));
                      }}
                    />
                    {members.length > 1 && (
                      <CloseButton
                        mt={28}
                        aria-label="Remove member"
                        onClick={() => {
                          setMembers(members.filter((_, j) => j !== i));
                        }}
                      />
                    )}
                  </Group>
                ))}
                <Button
                  variant="light"
                  onClick={() => {
                    setMembers([...members, emptyMember(members[0]?.lastName)]);
                  }}
                >
                  Add another member
                </Button>
              </Stack>
            </Stepper.Step>
            <Stepper.Step label="Confirm">
              <Stack mt="md">
                <Text>
                  <b>{householdName.trim()}</b> with {members.length}{' '}
                  {members.length === 1 ? 'member' : 'members'}:
                </Text>
                <List>
                  {members.map((m, i) => (
                    <List.Item key={i}>
                      {[m.firstName, m.lastName].filter(Boolean).join(' ')}
                      {m.birthDate ? ` (born ${formatBirthDate(m.birthDate)})` : ''}
                    </List.Item>
                  ))}
                </List>
                {!credentials && (
                  <PasswordInput
                    label="Your password"
                    description="The page was reloaded, so please enter your password again to finish."
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.currentTarget.value);
                    }}
                  />
                )}
                {error && <Alert color="red">{error}</Alert>}
                {progress && <Text c="dimmed">{stepLabels[progress]}</Text>}
              </Stack>
            </Stepper.Step>
          </Stepper>
          <Group justify="space-between">
            <Button
              variant="default"
              disabled={active === 0 || progress !== undefined}
              onClick={() => {
                setShowErrors(false);
                setActive((s) => s - 1);
              }}
            >
              Back
            </Button>
            {active < 2 ? (
              <Button onClick={next}>Next</Button>
            ) : (
              <Button
                loading={progress !== undefined}
                disabled={!credentials && !password}
                onClick={() => void finish()}
              >
                Create household
              </Button>
            )}
          </Group>
        </Stack>
      </Paper>
    </Center>
  );
}
