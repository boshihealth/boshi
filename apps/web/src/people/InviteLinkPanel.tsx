import { Alert, Button, CopyButton, Group, Stack, Text, TextInput } from '@mantine/core';
import type { InviteLink } from './accounts-api.ts';

interface InviteLinkPanelProps {
  link: InviteLink;
  /** First name of the person the link is for. */
  name: string;
  /** "invite" for someone joining, "reset" for someone choosing a new password. */
  purpose: 'invite' | 'reset';
  /** The link replaces earlier ones (sent again, or a reset), which stopped working. */
  replaced?: boolean;
  onDone: () => void;
}

/** Shows a one-time link with Copy and Share, and plain instructions for sending it. */
export function InviteLinkPanel({ link, name, purpose, replaced, onDone }: InviteLinkPanelProps) {
  const host = new URL(link.url).hostname;
  const localOnly = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  const canShare = typeof navigator.share === 'function';
  const until = formatUntil(link.expiresAt);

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
        The link works once, until {until}. Anyone who has it can set the password, so only send it
        to {name}.{replaced ? ` Links made for ${name} before this one no longer work.` : ''}
      </Text>
      {localOnly && (
        <Alert color="yellow" title="This link only works on the Boshi server itself">
          It starts with “{host}”. Whoever runs your Boshi server can set BOSHI_WEB_ORIGIN to the
          address your family’s phones use, then you can make the link again.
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
