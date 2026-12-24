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
import { useMediaQuery } from '@mantine/hooks';
import { useEffect, useRef, useState } from 'react';
import type { Credentials } from '../auth.ts';
import {
  emptyMember,
  formatBirthDate,
  validateHouseholdName,
  validateMember,
  type MemberInput,
} from '../household.ts';
import {
  checkDefaultLogin,
  DefaultLoginError,
  type DefaultLoginStatus,
} from '../settings/defaultLogin.ts';
import { DefaultLoginWarning } from '../settings/DefaultLoginWarning.tsx';
import { UsageDataSwitch } from '../settings/UsageDataDetails.tsx';
import { installerName, runSetup, type SetupProgress, type SetupStep } from '../setup.ts';
import { MemberFields } from './MemberFields.tsx';

const stepNames = ['Household', 'Family members', 'Usage data', 'Confirm'] as const;
const STEP_HOUSEHOLD = 0;
const STEP_MEMBERS = 1;
const STEP_CONFIRM = 3;

const stepLabels: Record<SetupStep, string> = {
  household: 'Creating your household…',
  members: 'Adding family members…',
  you: 'Making you the first member…',
  switch: 'Opening your household…',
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
  const [usageData, setUsageData] = useState(true);
  // On a phone the four step labels don't fit in a row: show the circles, and the current step's
  // name above them.
  const narrow = useMediaQuery('(max-width: 30em)');
  const [showErrors, setShowErrors] = useState(false);
  const [progress, setProgress] = useState<SetupStep>();
  const [error, setError] = useState<string>();
  // Kept between tries, so trying again after an error doesn't make a second household.
  const done = useRef<SetupProgress>({ patientIds: [] });
  // Once the household exists, going back to change it would no longer match what was made.
  const [created, setCreated] = useState(false);

  // The first member is the person setting up: fill in their name from their login, unless it is
  // Medplum's placeholder "Medplum Admin". Only fills empty boxes, so nothing typed is overwritten.
  useEffect(() => {
    let cancelled = false;
    // auth/me only gives the login's email; the server admin can read their whole User.
    medplum
      .get<{ user: User }>('auth/me')
      .then((me) => (me.user.id ? medplum.readResource('User', me.user.id) : undefined))
      .then((user) => {
        const name = installerName(user);
        if (!cancelled && (name.firstName || name.lastName)) {
          setMembers((current) =>
            current.map((m, i) => (i === 0 && !m.firstName && !m.lastName ? { ...m, ...name } : m)),
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  // Medplum's publicly known admin login must not work (ADR-016). Checked on arrival, out of
  // sight unless something is wrong; setup itself checks again before creating anything.
  const [loginStatus, setLoginStatus] = useState<DefaultLoginStatus>();
  const [loginCheck, setLoginCheck] = useState(0);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let cancelled = false;
    void checkDefaultLogin(medplum.getBaseUrl()).then((status) => {
      if (!cancelled) {
        setLoginStatus(status);
        setChecking(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [medplum, loginCheck]);

  function recheckLogin() {
    setChecking(true);
    setError(undefined);
    setLoginCheck((n) => n + 1);
  }

  const nameError = validateHouseholdName(householdName);
  const memberErrors = members.map((m) => validateMember(m));
  const membersValid = memberErrors.every((e) => e === undefined);

  function next() {
    const valid =
      active === STEP_HOUSEHOLD ? !nameError : active === STEP_MEMBERS ? membersValid : true;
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
      await runSetup(
        medplum,
        signInAs,
        { householdName, members, usageData },
        setProgress,
        undefined,
        done.current,
      );
      onDone();
      // Signing in to the new household re-renders the app on the family home.
    } catch (err) {
      setProgress(undefined);
      setCreated(!!done.current.project);
      if (err instanceof DefaultLoginError) {
        setLoginStatus(err.status);
        return;
      }
      setError(err instanceof Error ? err.message : 'Setup failed. Please try again.');
    }
  }

  const blocked = loginStatus === 'unsafe' || loginStatus === 'unknown';

  return (
    <Center mih="100vh" p={{ base: 'xs', sm: 'md' }}>
      <Paper withBorder shadow="sm" p={{ base: 'md', sm: 'xl' }} w="100%" maw={640}>
        <Stack>
          <div>
            <Title order={2}>Welcome to Boshi Health</Title>
            <Text c="dimmed">
              Let's set up your family's health record. It takes a few minutes.
            </Text>
          </div>
          {blocked ? (
            <DefaultLoginWarning status={loginStatus} checking={checking} onRetry={recheckLogin} />
          ) : (
            <>
              {narrow && (
                <Text size="sm" fw={600}>
                  Step {Math.min(active, STEP_CONFIRM) + 1} of {stepNames.length}:{' '}
                  {stepNames[Math.min(active, STEP_CONFIRM)]}
                </Text>
              )}
              <Stepper active={active} size="xs">
                <Stepper.Step label={narrow ? undefined : stepNames[0]}>
                  <TextInput
                    mt="md"
                    label="What should we call your household?"
                    withAsterisk
                    placeholder="The Shen family"
                    value={householdName}
                    error={showErrors ? nameError : undefined}
                    onChange={(e) => {
                      setHouseholdName(e.currentTarget.value);
                    }}
                  />
                </Stepper.Step>
                <Stepper.Step label={narrow ? undefined : stepNames[1]}>
                  <Stack mt="md">
                    <Text size="sm" c="dimmed">
                      Start with yourself, then add everyone whose health you'll keep track of. You
                      can add more later.
                    </Text>
                    {members.map((member, i) => (
                      <Stack key={i} gap={4}>
                        <Text size="sm" fw={600} c={i === 0 ? 'plum.8' : 'dimmed'}>
                          {i === 0 ? 'You' : `Family member ${String(i + 1)}`}
                        </Text>
                        <Group align="flex-start" wrap="nowrap" gap="xs">
                          <MemberFields
                            value={member}
                            error={showErrors ? memberErrors[i] : undefined}
                            onChange={(value) => {
                              setMembers(members.map((m, j) => (j === i ? value : m)));
                            }}
                          />
                          {i > 0 && (
                            <CloseButton
                              mt={28}
                              aria-label={`Remove family member ${String(i + 1)}`}
                              onClick={() => {
                                setMembers(members.filter((_, j) => j !== i));
                              }}
                            />
                          )}
                        </Group>
                      </Stack>
                    ))}
                    <Button
                      variant="light"
                      onClick={() => {
                        setMembers([...members, emptyMember(members[0]?.lastName)]);
                      }}
                    >
                      Add a family member
                    </Button>
                  </Stack>
                </Stepper.Step>
                <Stepper.Step label={narrow ? undefined : stepNames[2]}>
                  <Stack mt="md">
                    <Text>
                      Boshi can send its makers anonymous usage data, so we learn what works and
                      what breaks. It never includes your family's health information.
                    </Text>
                    <UsageDataSwitch checked={usageData} onChange={setUsageData} />
                    <Text size="sm" c="dimmed">
                      You can change this any time in Settings. Boshi doesn't collect usage data
                      yet; your choice is saved for when it does.
                    </Text>
                  </Stack>
                </Stepper.Step>
                <Stepper.Step label={narrow ? undefined : stepNames[3]}>
                  <Stack mt="md">
                    <Text>
                      <b>{householdName.trim()}</b> with {members.length}{' '}
                      {members.length === 1 ? 'member' : 'members'}:
                    </Text>
                    <List>
                      {members.map((m, i) => (
                        <List.Item key={i}>
                          {[m.firstName, m.lastName].filter(Boolean).join(' ')}
                          {i === 0 ? ' (you)' : ''}
                          {m.birthDate ? ` (born ${formatBirthDate(m.birthDate)})` : ''}
                        </List.Item>
                      ))}
                    </List>
                    <Text size="sm">
                      Anonymous usage data: <b>{usageData ? 'on' : 'off'}</b>
                    </Text>
                    <Text size="sm" c="dimmed">
                      Once you're in, you can invite the other parent from Settings → People.
                    </Text>
                    {!credentials && (
                      <PasswordInput
                        label="Your password"
                        withAsterisk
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
                  disabled={active === STEP_HOUSEHOLD || progress !== undefined || created}
                  onClick={() => {
                    setShowErrors(false);
                    setActive((s) => s - 1);
                  }}
                >
                  Back
                </Button>
                {active < STEP_CONFIRM ? (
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
            </>
          )}
        </Stack>
      </Paper>
    </Center>
  );
}
