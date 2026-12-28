import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { validateHouseholdName } from '../household.ts';
import type { InviteResult } from '../people/people.ts';
import { createHouseholdFor, type HouseholdForOther } from './manage-household.ts';
import { SentInvite } from './SentInvite.tsx';

interface ForOtherFormProps {
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}

/** A new household for someone else, who gets a link. Only for whoever runs the server. */
export function ForOtherForm({ onBusy, onClose }: ForOtherFormProps) {
  const medplum = useMedplum();
  const [input, setInput] = useState<HouseholdForOther>({
    name: '',
    firstName: '',
    lastName: '',
    email: '',
  });
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<InviteResult>();
  const firstName = input.firstName.trim();
  const problems = {
    name: validateHouseholdName(input.name),
    firstName: firstName ? undefined : 'Add their first name.',
    lastName: input.lastName.trim() ? undefined : 'Add their last name.',
    email: input.email.trim() ? undefined : 'Add their email address.',
  };

  async function run() {
    if (Object.values(problems).some(Boolean)) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    onBusy(true);
    setError(undefined);
    try {
      setResult(await createHouseholdFor(medplum, input));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  if (result) {
    return (
      <SentInvite result={result} name={firstName} household={input.name.trim()} onDone={onClose}>
        <Text size="sm">
          {input.name.trim()} is ready. {firstName} is its admin, and you’re not in it.
          {result.kind === 'link' &&
            ' If the link is lost, fill in this form again with the same household name and email.'}
        </Text>
      </SentInvite>
    );
  }

  const field = (key: keyof HouseholdForOther, label: string, type = 'text') => (
    <TextInput
      label={label}
      type={type}
      withAsterisk
      autoComplete="off"
      value={input[key]}
      disabled={busy}
      error={showErrors ? problems[key] : undefined}
      onChange={(e) => {
        setInput({ ...input, [key]: e.currentTarget.value });
      }}
    />
  );
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <Stack>
        <Text size="sm">
          They’ll be its admin and first member. You won’t be in it or see anything in it, but the
          backups you make of this server include it.
        </Text>
        {field('name', 'Household name')}
        <Group grow align="flex-start">
          {field('firstName', 'Their first name')}
          {field('lastName', 'Their last name')}
        </Group>
        {field('email', 'Their email', 'email')}
        <Text size="sm" c="dimmed">
          Nothing is emailed: you get a link to send. Usage data is off until they turn it on.
        </Text>
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Create
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
