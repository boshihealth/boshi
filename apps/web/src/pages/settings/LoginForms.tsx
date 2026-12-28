import { Alert, Button, Group, PasswordInput, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import { useState, type ReactNode } from 'react';
import { Modal } from '../../components/Popup.tsx';
import type { InviteLink } from '../../people/accounts-api.ts';
import { changeMyEmail, changeMyPassword, SignInAgainError } from '../../people/my-login.ts';
import { PASSWORD_RULES, passwordProblem } from '../../people/password.ts';
import { changeEmailOf, firstNameOf, type Person } from '../../people/people.ts';

interface MyLoginButtonsProps {
  /** The email they sign in with now. */
  email: string;
  onChanged: () => void;
}

/** For your own login, admin or not: change its email or password. */
export function MyLoginButtons({ email, onChanged }: MyLoginButtonsProps) {
  const [changing, setChanging] = useState<'email' | 'password'>();
  const [busy, setBusy] = useState(false);
  const close = () => {
    setChanging(undefined);
  };
  const form = {
    onBusy: setBusy,
    onCancel: close,
    onDone: () => {
      close();
      onChanged();
    },
  };
  return (
    <Group gap="xs">
      <Button
        size="xs"
        variant="default"
        onClick={() => {
          setChanging('email');
        }}
      >
        Change email
      </Button>
      <Button
        size="xs"
        variant="default"
        onClick={() => {
          setChanging('password');
        }}
      >
        Change password
      </Button>
      <Modal
        opened={!!changing}
        // Stays open while it runs, so the result is always seen.
        onClose={() => {
          if (!busy) {
            close();
          }
        }}
        title={changing === 'email' ? 'Change email' : 'Change password'}
        centered
      >
        {changing === 'email' && <ChangeMyEmail current={email} {...form} />}
        {changing === 'password' && <ChangeMyPassword email={email} {...form} />}
      </Modal>
    </Group>
  );
}

interface FormProps {
  /** While it saves, the dialog shouldn't be closed. */
  onBusy: (busy: boolean) => void;
  onCancel: () => void;
  onDone: () => void;
}

const SIGNED_OUT_ELSEWHERE = 'You’ll stay signed in here and be signed out on your other devices.';
const CHECK_FOR_TYPOS =
  'Boshi doesn’t send a confirmation email, so check the new address for typos.';

function emailProblem(address: string, current: string | undefined): string | undefined {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    return 'Enter an email address, like jane@example.com.';
  }
  return address === current ? 'That’s already the email address.' : undefined;
}

function NewEmailInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <TextInput
      label="New email"
      type="email"
      autoComplete="off"
      withAsterisk
      data-autofocus
      value={value}
      onChange={(e) => {
        onChange(e.currentTarget.value);
      }}
    />
  );
}

function ChangeMyEmail({ current, ...form }: FormProps & { current: string }) {
  const medplum = useMedplum();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const address = email.trim().toLowerCase();
  return (
    <ChangeForm
      {...form}
      problem={emailProblem(address, current) ?? (password ? undefined : 'Enter your password.')}
      done={`You now sign in with ${address}.`}
      save={() => changeMyEmail(medplum, { email: address, password })}
    >
      <Text size="sm">
        You sign in with <b>{current}</b> now. {SIGNED_OUT_ELSEWHERE} {CHECK_FOR_TYPOS}
      </Text>
      <NewEmailInput value={email} onChange={setEmail} />
      <PasswordInput
        label="Your password"
        autoComplete="current-password"
        withAsterisk
        value={password}
        onChange={(e) => {
          setPassword(e.currentTarget.value);
        }}
      />
    </ChangeForm>
  );
}

function ChangeMyPassword({ email, ...form }: FormProps & { email: string }) {
  const medplum = useMedplum();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  return (
    <ChangeForm
      {...form}
      problem={current ? passwordProblem(next, confirmation) : 'Enter your current password.'}
      done="Your password was changed."
      save={() => changeMyPassword(medplum, { current, next })}
    >
      <Text size="sm">{SIGNED_OUT_ELSEWHERE}</Text>
      {/* For password managers: which login this is. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <PasswordInput
        label="Current password"
        autoComplete="current-password"
        withAsterisk
        data-autofocus
        value={current}
        onChange={(e) => {
          setCurrent(e.currentTarget.value);
        }}
      />
      <PasswordInput
        label="New password"
        description={PASSWORD_RULES}
        autoComplete="new-password"
        withAsterisk
        value={next}
        onChange={(e) => {
          setNext(e.currentTarget.value);
        }}
      />
      <PasswordInput
        label="Type it again"
        autoComplete="new-password"
        withAsterisk
        value={confirmation}
        onChange={(e) => {
          setConfirmation(e.currentTarget.value);
        }}
      />
    </ChangeForm>
  );
}

interface ChangeTheirEmailProps extends Omit<FormProps, 'onDone'> {
  person: Person;
  /** With a new invite link if they hadn't joined yet, as the one they had stops working. */
  onDone: (link: InviteLink | undefined) => void;
}

/** For an admin: the email someone else signs in with. */
export function ChangeTheirEmail({ person, ...form }: ChangeTheirEmailProps) {
  const medplum = useMedplum();
  const [email, setEmail] = useState('');
  const firstName = firstNameOf(person);
  const address = email.trim().toLowerCase();
  return (
    <ChangeForm
      {...form}
      problem={emailProblem(address, person.email)}
      done={`${firstName} now signs in with ${address}.`}
      save={() => changeEmailOf(medplum, person, address)}
    >
      <Text size="sm">
        {person.email && (
          <>
            {firstName} signs in with <b>{person.email}</b> now.{' '}
          </>
        )}
        {person.pending
          ? `The invite link you sent stops working, so you’ll get a new one to send.`
          : `Their password stays the same, and they’re signed out on all their devices.`}{' '}
        {CHECK_FOR_TYPOS}
      </Text>
      <NewEmailInput value={email} onChange={setEmail} />
    </ChangeForm>
  );
}

interface ChangeFormProps<T> extends Omit<FormProps, 'onDone'> {
  /** What is still wrong with the form, if anything. */
  problem: string | undefined;
  /** Said once it is saved. */
  done: string;
  save: () => Promise<T>;
  onDone: (saved: T) => void;
  children: ReactNode;
}

function ChangeForm<T>({
  problem,
  done,
  save,
  onBusy,
  onCancel,
  onDone,
  children,
}: ChangeFormProps<T>) {
  const medplum = useMedplum();
  const [showProblem, setShowProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const running = (value: boolean) => {
    setBusy(value);
    onBusy(value);
  };

  async function run() {
    setError(undefined);
    if (problem) {
      setShowProblem(true);
      return;
    }
    running(true);
    try {
      const saved = await save();
      notifications.show({ message: done });
      running(false);
      onDone(saved);
    } catch (err) {
      running(false);
      if (err instanceof SignInAgainError) {
        // Saved, and signed out everywhere: only the sign-in page can help now.
        notifications.show({ message: `${done} Please sign in again.` });
        medplum.clearActiveLogin();
        return;
      }
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) {
          void run();
        }
      }}
    >
      <Stack>
        {children}
        {showProblem && problem && <Alert color="red">{problem}</Alert>}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Save
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
