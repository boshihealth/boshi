import { Button, Group, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { InviteLinkPanel } from '../people/InviteLinkPanel.tsx';
import type { InviteResult } from '../people/people.ts';

interface SentInviteProps {
  result: InviteResult;
  /** First name of the person who becomes the admin. */
  name: string;
  household: string;
  /** What happens next. */
  children?: ReactNode;
  onDone: () => void;
}

/** How someone gets into a household that becomes theirs: a link to send, or their own login. */
export function SentInvite({ result, name, household, children, onDone }: SentInviteProps) {
  if (result.kind === 'link') {
    return (
      <Stack>
        {children}
        <InviteLinkPanel link={result.link} name={name} purpose="invite" onDone={onDone} />
        <Text size="sm" c="dimmed">
          To open it on this device, sign out of Boshi first.
        </Text>
      </Stack>
    );
  }
  return (
    <Stack>
      {children}
      <Text size="sm">
        {result.kind === 'existing'
          ? `There’s no link to send: ${name} already has a login here, and finds ${household} when they sign in.`
          : `${name} was already invited to another household here and hasn’t chosen a password yet. The link from that invite works for ${household} too.`}
      </Text>
      <Group justify="flex-end">
        <Button onClick={onDone}>Done</Button>
      </Group>
    </Stack>
  );
}
