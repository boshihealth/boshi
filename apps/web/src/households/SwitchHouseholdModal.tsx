import { Alert, Button, Group, PasswordInput, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useMedplum } from '@medplum/react-hooks';
import type { User } from '@medplum/fhirtypes';
import { useState, type SyntheticEvent } from 'react';
import { useMatch, useNavigate } from 'react-router';
import { Modal } from '../components/Popup.tsx';
import { signIn } from '../auth.ts';
import {
  MEMBER_TABS,
  memberTabPath,
  rememberMember,
  useMembers,
} from '../members/MembersContext.tsx';
import { HouseholdChoice } from './HouseholdChoice.tsx';
import {
  currentHousehold,
  knownHouseholds,
  switchHousehold,
  type HouseholdOption,
} from './households.ts';
import { myPatientId } from './linked.ts';
import { countUse, flushUsage } from '../settings/usage.ts';

interface SwitchHouseholdModalProps {
  opened: boolean;
  onClose: () => void;
}

/**
 * Switch household, from the gear menu. A household already opened on this device opens straight
 * away with its saved login; otherwise (or once that login has run out) it asks for the password.
 */
export function SwitchHouseholdModal({ opened, onClose }: SwitchHouseholdModalProps) {
  const phone = useMediaQuery('(max-width: 36em)');
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      fullScreen={phone}
      radius="lg"
      title={<Text fw={600}>Switch household</Text>}
    >
      {opened && <SwitchHousehold onClose={onClose} />}
    </Modal>
  );
}

function SwitchHousehold({ onClose }: { onClose: () => void }) {
  const medplum = useMedplum();
  const navigate = useNavigate();
  const [households] = useState(() => knownHouseholds(medplum));
  const current = currentHousehold(medplum)?.projectId;
  const [busy, setBusy] = useState<string>();
  const [needsPassword, setNeedsPassword] = useState<HouseholdOption>();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();

  // Looking at yourself? Then stay on yourself in the other household (linked profiles).
  const { currentMemberId } = useMembers();
  const onMyself = !!currentMemberId && currentMemberId === myPatientId(medplum);
  const tab = useMatch('/members/:id/:tab/*')?.params.tab;
  const memberTab = MEMBER_TABS.find((t) => t === tab);

  function opened() {
    onClose();
    const projectId = medplum.getProject()?.id;
    const me = myPatientId(medplum);
    if (onMyself && projectId && me) {
      rememberMember(projectId, me);
      void navigate(memberTab ? memberTabPath(memberTab, me) : '/');
      return;
    }
    void navigate('/');
  }

  async function choose(projectId: string) {
    const household = households.find((h) => h.projectId === projectId);
    if (!household) {
      return;
    }
    setBusy(projectId);
    setError(undefined);
    // Handed over first, so it counts for the household being left.
    countUse('settings.switch-household');
    await flushUsage(medplum);
    const switched = await switchHousehold(medplum, household);
    setBusy(undefined);
    if (switched) {
      opened();
    } else {
      setNeedsPassword(household);
    }
  }

  async function submitPassword(event: SyntheticEvent) {
    event.preventDefault();
    if (!needsPassword) {
      return;
    }
    setBusy(needsPassword.projectId);
    setError(undefined);
    try {
      const me = await medplum.get<{ user: User }>('auth/me', { cache: 'no-cache' });
      await signIn(medplum, { email: me.user.email ?? '', password }, needsPassword.projectId);
      opened();
    } catch (err) {
      setError(
        err instanceof Error && /invalid/i.test(err.message)
          ? "That password didn't work. Please try again."
          : `Couldn't open ${needsPassword.name}. Please try again.`,
      );
      setBusy(undefined);
    }
  }

  if (needsPassword) {
    return (
      <form onSubmit={(e) => void submitPassword(e)}>
        <Stack>
          <Text>
            Enter your password to open <b>{needsPassword.name}</b> on this device. Next time it
            opens straight away.
          </Text>
          {error && <Alert color="red">{error}</Alert>}
          <PasswordInput
            label="Your password"
            autoComplete="current-password"
            required
            data-autofocus
            value={password}
            onChange={(e) => {
              setPassword(e.currentTarget.value);
            }}
          />
          <Group justify="space-between">
            <Button
              variant="default"
              onClick={() => {
                setNeedsPassword(undefined);
                setError(undefined);
              }}
            >
              Back
            </Button>
            <Button type="submit" loading={!!busy} disabled={!password}>
              Open {needsPassword.name}
            </Button>
          </Group>
        </Stack>
      </form>
    );
  }

  return (
    <Stack>
      {households.length <= 1 ? (
        <Text c="dimmed">
          You’re only in one household. When someone adds you to another, sign out and back in to
          see it here.
        </Text>
      ) : (
        <HouseholdChoice
          households={households}
          currentProjectId={current}
          busyProjectId={busy}
          onChoose={(id) => void choose(id)}
        />
      )}
      {error && <Alert color="red">{error}</Alert>}
    </Stack>
  );
}
