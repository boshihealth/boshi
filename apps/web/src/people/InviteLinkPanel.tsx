import {
  Alert,
  Button,
  Group,
  Input,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useRef, useState } from 'react';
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
  // Home first: it needs nothing installed.
  const [place, setPlace] = useState<'home' | 'away'>('home');
  const [copiedUrl, setCopiedUrl] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const url = place === 'home' ? (link.homeUrl ?? link.url) : link.url;
  const copied = copiedUrl === url;
  const host = new URL(url).hostname;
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
      {link.homeUrl && (
        <Input.Wrapper
          label={`Where will ${name} open it?`}
          description={
            place === 'home'
              ? 'On your home Wi-Fi, with nothing to install.'
              : `Anywhere, once ${name} has your VPN (such as Tailscale) set up and turned on.`
          }
        >
          <SegmentedControl
            fullWidth
            mt="xs"
            aria-label={`Where will ${name} open it?`}
            data={[
              { value: 'home', label: 'At home' },
              { value: 'away', label: 'Through a VPN' },
            ]}
            value={place}
            onChange={(value) => {
              setPlace(value === 'away' ? 'away' : 'home');
            }}
          />
        </Input.Wrapper>
      )}
      <TextInput
        ref={input}
        readOnly
        aria-label="Link"
        value={url}
        onFocus={(e) => {
          e.currentTarget.select();
        }}
      />
      <Group grow>
        <Button
          variant={copied ? 'light' : 'filled'}
          color={copied ? 'teal' : undefined}
          onClick={() => {
            void copyFrom(input.current).then((done) => {
              setCopiedUrl(done ? url : undefined);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy link'}
        </Button>
        {canShare && (
          <Button
            variant="light"
            onClick={() => {
              navigator.share({ title: 'Boshi Health', url }).catch(() => undefined);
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
          Whoever runs your Boshi server can open it to your home network with
          deploy/scripts/home-network.sh, then you can make the link again.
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

/** Copies what is in the field. Browsers offer the clipboard only over HTTPS, not on plain http. */
async function copyFrom(field: HTMLInputElement | null): Promise<boolean> {
  if (!field) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(field.value);
    return true;
  } catch {
    field.focus();
    field.select();
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the only way without HTTPS
    return document.execCommand('copy');
  }
}

function formatUntil(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
