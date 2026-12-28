import { Alert, Button, Group, Loader, NativeSelect, Stack, Text, TextInput } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { Modal } from '../components/Popup.tsx';
import { memberDisplayName, memberInputOf } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';
import type { InviteResult } from '../people/people.ts';
import { startHandOver } from './manage-household.ts';
import { SentInvite } from './SentInvite.tsx';

interface HandOverModalProps {
  onClose: () => void;
  onStarted: () => void;
}

/** Makes someone else the household's admin instead of the signed-in person. Mount while open. */
export function HandOverModal({ onClose, onStarted }: HandOverModalProps) {
  const medplum = useMedplum();
  const { members } = useMembers();
  // Family members with a login of their own; undefined until known.
  const [withLogin, setWithLogin] = useState<ReadonlySet<string>>();
  const [memberId, setMemberId] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<InviteResult>();
  const household = medplum.getProject()?.name ?? 'this household';
  const member = members?.find((m) => m.id === memberId);
  const firstName = member ? memberInputOf(member).firstName || memberDisplayName(member) : '';
  const needsEmail = !!member && !withLogin?.has(memberId);

  useEffect(() => {
    let cancelled = false;
    const mine = medplum.getProjectMembership()?.id;
    medplum
      .searchResources('ProjectMembership', { _count: '200' }, { cache: 'no-cache' })
      .then((memberships) => {
        if (!cancelled) {
          setWithLogin(
            new Set(
              memberships
                .filter((m) => m.id !== mine && m.active !== false)
                .map((m) => m.profile.reference?.replace('Patient/', '') ?? ''),
            ),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Couldn’t load who can sign in. Please try again.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  async function run() {
    if (!member) {
      setError('Choose a family member.');
      return;
    }
    if (needsEmail && !email.trim()) {
      setError('Add their email address.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      setResult(
        await startHandOver(medplum, {
          patientId: memberId,
          ...(needsEmail ? { email: email.trim() } : {}),
        }),
      );
      onStarted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      opened
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      title={result ? `Waiting for ${firstName}` : `Hand over ${household}`}
      centered
    >
      {result ? (
        <SentInvite result={result} name={firstName} household={household} onDone={onClose}>
          <Text size="sm">
            {household} becomes {firstName}’s the first time they open it. Your access ends then.
          </Text>
        </SentInvite>
      ) : !withLogin && !error ? (
        <Loader size="sm" />
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <Stack>
            <Text size="sm">
              Someone in the family becomes its admin, with their own login. All records stay in it.
              Your access ends when they first open it; until then you can cancel.
            </Text>
            <NativeSelect
              label="Who takes over?"
              withAsterisk
              value={memberId}
              disabled={busy}
              data={[
                { value: '', label: 'Choose a family member' },
                ...(members ?? []).map((m) => ({ value: m.id ?? '', label: memberDisplayName(m) })),
              ]}
              onChange={(e) => {
                setMemberId(e.currentTarget.value);
              }}
            />
            {needsEmail && (
              <TextInput
                label="Their email"
                description={`${firstName} signs in with it. It can’t be the one you sign in with. Nothing is emailed: you get a link to send.`}
                withAsterisk
                type="email"
                autoComplete="off"
                value={email}
                disabled={busy}
                onChange={(e) => {
                  setEmail(e.currentTarget.value);
                }}
              />
            )}
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" loading={busy}>
                Hand over
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}
