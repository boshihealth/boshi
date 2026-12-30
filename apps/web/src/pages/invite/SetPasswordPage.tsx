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
import { landingPath } from '../../members/MembersContext.tsx';
import {
  ASK_FOR_NEW_LINK,
  friendlySetPasswordError,
  PASSWORD_RULES,
  passwordProblem,
  setPasswordWithLink,
  type SetPasswordProblem,
} from '../../people/password.ts';

/** Invite links from before the accounts service: /setpassword/invite/start#code. */
const OLD_INVITE_LINK_ID = 'invite';

/**
 * Where someone chooses a password from a link their household admin sent (an invite, or a
 * new-password link), then signs them in. The links are Medplum's own one-time links
 * (/setpassword/:id/:secret?email=...), made by Boshi's accounts service; Medplum checks that the
 * link is unused and not expired.
 */
export function SetPasswordPage() {
  const medplum = useMedplum();
  const navigate = useNavigate();
  const { id = '', secret = '' } = useParams();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState(searchParams.get('email') ?? '');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<SetPasswordProblem | undefined>(() =>
    id === OLD_INVITE_LINK_ID
      ? {
          message: `This invite link is from an older version of Boshi and no longer works. ${ASK_FOR_NEW_LINK}`,
          linkDead: true,
        }
      : undefined,
  );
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
    try {
      await signIn(medplum, { email: email.trim(), password });
      void navigate(landingPath(medplum), { replace: true });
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
                <Title order={2}>Choose your password</Title>
                <Text c="dimmed">
                  For Boshi Health, your family’s health record. Then you’re signed in.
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
              <Text size="xs" c="dimmed">
                Boshi sends its makers anonymous usage data, never health information, unless your
                household’s admin turns it off. See what it covers in Settings, under Usage data.
              </Text>
            </Stack>
          </form>
        )}
      </Paper>
    </Center>
  );
}
