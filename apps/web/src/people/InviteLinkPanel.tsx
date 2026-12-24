import { Alert, Button, CopyButton, Group, Stack, Text, TextInput } from '@mantine/core';
import type { InviteLink } from './people.ts';

interface InviteLinkPanelProps {
  link: InviteLink;
  /** First name of the person the link is for. */
  name: string;
  /** "invite" for someone joining, "reset" for someone choosing a new password. */
  purpose: 'invite' | 'reset';
  onDone: () => void;
}

/** Shows a one-time link with Copy and Share, and plain instructions for sending it. */
export function InviteLinkPanel({ link, name, purpose, onDone }: InviteLinkPanelProps) {
  const host = new URL(link.url).hostname;
  const localOnly = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  const canShare = typeof navigator.share === 'function';
  const until = link.expiresAt ? formatUntil(link.expiresAt) : undefined;

  return (
    <Stack>
      <Text>
        Send this link to {name} by text message, email or chat.{' '}
        {purpose === 'invite'
          ? `${name} opens it, chooses a password, and is in.`
          : `${name} opens it and chooses a new password.`}
      </Text>
      <TextInput
        readOnly
        aria-label="Link"
        value={link.url}
        onFocus={(e) => {
          e.currentTarget.select();
        }}
      />
      <Group grow>
        <CopyButton value={link.url}>
          {({ copied, copy }) => (
            <Button
              variant={copied ? 'light' : 'filled'}
              color={copied ? 'teal' : undefined}
              onClick={copy}
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          )}
        </CopyButton>
        {canShare && (
          <Button
            variant="light"
            onClick={() => {
              navigator.share({ title: 'Boshi Health', url: link.url }).catch(() => undefined);
            }}
          >
            Share…
          </Button>
        )}
      </Group>
      <Text size="sm" c="dimmed">
        The link works once{until ? `, until ${until}` : ''}. Anyone who has it can set the
        password, so only send it to {name}.
      </Text>
      {localOnly && (
        <Alert color="yellow" title="This link only works on this computer">
          It starts with “{host}” because that is how Boshi is open here. Open Boshi at the address
          your family’s phones use, then make the link again.
        </Alert>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onDone}>
          Done
        </Button>
      </Group>
    </Stack>
  );
}

function formatUntil(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
