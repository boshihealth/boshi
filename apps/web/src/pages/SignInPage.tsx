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
import { signIn, SUPER_ADMIN_PROJECT_NAME, type Credentials } from '../auth.ts';

interface SignInPageProps {
  /** Called with the credentials when the server has no household yet, so setup can use them. */
  onFirstRun: (credentials: Credentials) => void;
}

export function SignInPage({ onFirstRun }: SignInPageProps) {
  const medplum = useMedplum();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: SyntheticEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await signIn(medplum, { email, password });
      if (medplum.getProject()?.name === SUPER_ADMIN_PROJECT_NAME) {
        onFirstRun({ email, password });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder shadow="sm" p="xl" w="100%" maw={420}>
        <form onSubmit={(e) => void handleSubmit(e)}>
          <Stack>
            <div>
              <Title order={2}>Boshi Health</Title>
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
      </Paper>
    </Center>
  );
}
