import { Alert, Button, Group, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { Modal } from '../components/Popup.tsx';
import type { InviteLink } from '../people/accounts-api.ts';
import { InviteLinkPanel } from '../people/InviteLinkPanel.tsx';
import { cancelHandOver, newHandOverLink, type HandOverStatus } from './manage-household.ts';

interface PendingHandOverProps {
  to: NonNullable<HandOverStatus['pending']>;
  onCancelled: () => void;
}

/** A hand-over that isn't finished: the new admin hasn't opened the household yet. */
export function PendingHandOver({ to, onCancelled }: PendingHandOverProps) {
  const medplum = useMedplum();
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<InviteLink>();
  const closeLink = () => {
    setLink(undefined);
  };

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Something went wrong. Please try again.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Alert title={`Being handed over to ${to.name}`}>
      <Text size="sm">
        {to.email && `They sign in with ${to.email}. `}Your access ends when they first open this
        household.
      </Text>
      <Group gap="xs" mt="sm">
        {!to.joined && (
          <Button
            size="xs"
            variant="default"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setLink(await newHandOverLink(medplum, to.membershipId));
              })
            }
          >
            New link
          </Button>
        )}
        <Button
          size="xs"
          variant="default"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await cancelHandOver(medplum);
              onCancelled();
            })
          }
        >
          Cancel hand-over
        </Button>
      </Group>
      <Modal opened={!!link} onClose={closeLink} title={`Send ${to.name} this link`} centered>
        {link && (
          <InviteLinkPanel
            link={link}
            name={to.name}
            purpose="invite"
            replaced
            onDone={closeLink}
          />
        )}
      </Modal>
    </Alert>
  );
}
