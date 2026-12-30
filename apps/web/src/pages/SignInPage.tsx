import {
  Alert,
  Button,
  Center,
  Group,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState, type SyntheticEvent } from 'react';
import { useNavigate } from 'react-router';
import {
  finishSignIn,
  startSignIn,
  SUPER_ADMIN_PROJECT_NAME,
  type Credentials,
  type SignInResult,
} from '../auth.ts';
import { Logo } from '../components/Logo.tsx';
import { HouseholdChoice } from '../households/HouseholdChoice.tsx';
import { landingPath } from '../members/MembersContext.tsx';

interface SignInPageProps {
  /** Called with the credentials when the server has no household yet, so setup can use them. */
  onFirstRun: (credentials: Credentials) => void;
}

type Choosing = Extract<SignInResult, { kind: 'choose' }>;

export function SignInPage({ onFirstRun }: SignInPageProps) {
  const medplum = useMedplum();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Someone in several households picks one after their password is checked.
  const [choosing, setChoosing] = useState<Choosing>();
  const [opening, setOpening] = useState<string>();

  async function handleSubmit(event: SyntheticEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const result = await startSignIn(medplum, { email, password });
      if (result.kind === 'choose') {
        setChoosing(result);
        setPassword('');
      } else if (medplum.getProject()?.name === SUPER_ADMIN_PROJECT_NAME) {
        onFirstRun({ email, password });
      } else {
        void navigate(landingPath(medplum), { replace: true });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign-in failed.';
      // Medplum allows a handful of sign-ins a minute.
      setError(
        /too many requests/i.test(message)
          ? 'Too many sign-ins in a row. Please wait a minute and try again.'
          : message,
      );
    } finally {
      setBusy(false);
    }
  }

  async function choose(projectId: string) {
    const household = choosing?.households.find((h) => h.projectId === projectId);
    if (!choosing || !household?.membershipId) {
      return;
    }
    setOpening(projectId);
    setError(undefined);
    try {
      await finishSignIn(medplum, choosing.login, household.membershipId, choosing.households);
      void navigate(landingPath(medplum), { replace: true });
    } catch {
      // The sign-in step can run out while the list is open; start again from the password.
      setChoosing(undefined);
      setError("Sorry, that didn't work. Please sign in again.");
    } finally {
      setOpening(undefined);
    }
  }

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder shadow="sm" p="xl" w="100%" maw={420}>
        {choosing ? (
          <Stack>
            <div>
              <Title order={2}>Which household?</Title>
              <Text c="dimmed">You belong to more than one. You can switch any time.</Text>
            </div>
            <HouseholdChoice
              households={choosing.households}
              busyProjectId={opening}
              onChoose={(id) => void choose(id)}
            />
            <Button
              variant="subtle"
              onClick={() => {
                setChoosing(undefined);
              }}
            >
              Use a different account
            </Button>
          </Stack>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)}>
            <Stack>
              <div>
                <Group gap="sm" wrap="nowrap">
                  <Logo size={44} />
                  <Title order={2}>Boshi Health</Title>
                </Group>
                <Text c="dimmed">Your family's health, in one place.</Text>
              </div>
              {error && <Alert color="red">{error}</Alert>}
              <TextInput
                label="Email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.currentTarget.value);
                }}
              />
              <PasswordInput
                label="Password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.currentTarget.value);
                }}
              />
              <Button type="submit" loading={busy}>
                Sign in
              </Button>
            </Stack>
          </form>
        )}
      </Paper>
    </Center>
  );
}
