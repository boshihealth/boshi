import {
  Alert,
  Button,
  Center,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState, type SyntheticEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { signIn } from '../../auth.ts';
import { HOUSEHOLD_PARAM, rememberHousehold } from '../../people/household-memory.ts';
import {
  friendlySetPasswordError,
  PASSWORD_RULES,
  passwordProblem,
  setPasswordWithLink,
  type SetPasswordProblem,
} from '../../people/password.ts';

/**
 * Where an invited parent chooses a password, from the one-time link an admin sent them
 * (/setpassword/:id/:secret?household=...&email=...). Then it signs them in to the household.
 * The same page serves "forgot password" links an admin makes in Settings.
 */
export function SetPasswordPage() {
  const medplum = useMedplum();
  const navigate = useNavigate();
  const { id = '', secret = '' } = useParams();
  const [searchParams] = useSearchParams();
  const household = searchParams.get(HOUSEHOLD_PARAM) ?? undefined;
  const [email, setEmail] = useState(searchParams.get('email') ?? '');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<SetPasswordProblem>();
  const [savedButNotSignedIn, setSavedButNotSignedIn] = useState(false);

  const formError = !email.trim()
    ? 'Add your email address.'
    : passwordProblem(password, confirmation);

  async function handleSubmit(event: SyntheticEvent) {
    event.preventDefault();
    if (formError) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setProblem(undefined);
    try {
      await setPasswordWithLink(medplum, id, secret, password);
    } catch (err) {
      setProblem(friendlySetPasswordError(err));
      setBusy(false);
      return;
    }
    rememberHousehold(household);
    try {
      await signIn(medplum, { email: email.trim(), password }, household);
      void navigate('/', { replace: true });
    } catch {
      setSavedButNotSignedIn(true);
      setBusy(false);
    }
  }

  const goToSignIn = () => {
    void navigate('/', { replace: true });
  };

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder shadow="sm" p="xl" w="100%" maw={420}>
        {savedButNotSignedIn ? (
          <Stack>
            <Title order={2}>Password saved</Title>
            <Text>Sign in with your email and your new password.</Text>
            <Button onClick={goToSignIn}>Go to sign in</Button>
          </Stack>
        ) : problem?.linkDead ? (
          <Stack>
            <Title order={2}>This link can’t be used</Title>
            <Alert color="yellow">{problem.message}</Alert>
            <Button variant="default" onClick={goToSignIn}>
              Go to sign in
            </Button>
          </Stack>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} noValidate>
            <Stack>
              <div>
                <Title order={2}>Welcome to Boshi Health</Title>
                <Text c="dimmed">
                  You’ve been invited to your family’s health record. Choose a password to finish.
                </Text>
              </div>
              <TextInput
                label="Your email"
                description="You’ll sign in with it."
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.currentTarget.value);
                }}
              />
              <PasswordInput
                label="New password"
                description={PASSWORD_RULES}
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.currentTarget.value);
                }}
              />
              <PasswordInput
                label="Type it again"
                autoComplete="new-password"
                required
                value={confirmation}
                onChange={(e) => {
                  setConfirmation(e.currentTarget.value);
                }}
              />
              {showErrors && formError && <Alert color="red">{formError}</Alert>}
              {problem && <Alert color="red">{problem.message}</Alert>}
              <Button type="submit" loading={busy}>
                Save and sign in
              </Button>
            </Stack>
          </form>
        )}
      </Paper>
    </Center>
  );
}
