import { Alert, Button, Group, Select, Stack, Text } from '@mantine/core';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Modal } from '../../components/Popup.tsx';
import { memberDisplayName } from '../../household.ts';
import { useMembers } from '../../members/MembersContext.tsx';
import {
  bringInRecords,
  disconnectPortal,
  loadConnections,
  openPortal,
  startConnection,
  type ConnectionList,
  type PortalConnection,
} from '../../portals/connector-api.ts';
import { ConnectionCard } from './ConnectionCard.tsx';
import { SettingsSection } from './SettingsSection.tsx';

/** What the connector service says when the portal sends the person back (/settings?portal=…). */
const RESULTS: Record<string, { color: string; text: string }> = {
  connected: { color: 'green', text: 'Connected. Check below that it’s the right person.' },
  updating: { color: 'green', text: 'Signed in. New records come in below.' },
  cancelled: { color: 'yellow', text: 'Nothing was connected: access wasn’t allowed.' },
  expired: {
    color: 'yellow',
    text: 'That sign-in took too long or was finished in another browser. Please connect again.',
  },
  'other-member': {
    color: 'red',
    text: 'Not connected: those portal records are already connected to another family member.',
  },
  failed: {
    color: 'red',
    text: 'The portal sign-in didn’t work. Please try again in a few minutes.',
  },
};

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Please try again.';

/** How often to look while records are coming in. */
const POLL_MS = 2000;

/** Connecting members to their patient portals. Household admins only. */
export function PatientPortals() {
  const medplum = useMedplum();
  const { members = [] } = useMembers();
  const [params, setParams] = useSearchParams();
  // Kept after the address is cleaned up, so reloading the page doesn't say it again.
  const [result] = useState(() => RESULTS[params.get('portal') ?? '']);
  const [openedAt] = useState(() => Date.now());
  const [list, setList] = useState<ConnectionList>();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (params.has('portal')) {
      setParams(
        (current) => {
          current.delete('portal');
          return current;
        },
        { replace: true },
      );
    }
  }, [params, setParams]);

  useEffect(() => {
    let cancelled = false;
    loadConnections(medplum)
      .then((loaded) => {
        if (!cancelled) {
          setList(loaded);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(errorText(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  // While records are coming in, look again every couple of seconds; then show them everywhere.
  const syncing = list?.connections.some((c) => c.syncing) === true;
  useEffect(() => {
    if (!syncing) {
      return;
    }
    let cancelled = false;
    const timer = setInterval(() => {
      loadConnections(medplum)
        .then((loaded) => {
          if (!cancelled) {
            medplum.invalidateAll();
            setList(loaded);
          }
        })
        // One missed look is no matter; the next may get through.
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [medplum, syncing]);

  /** Goes to the portal's sign-in, for a new connection or an earlier one (`busyWith`). */
  async function signIn(memberId: string, busyWith: string) {
    setBusy(busyWith);
    setError(undefined);
    try {
      // Leaves Boshi; the button stays busy until the portal's page opens.
      openPortal(await startConnection(medplum, memberId));
    } catch (err) {
      setChoosing(false);
      setError(errorText(err));
      setBusy(undefined);
    }
  }

  /** Does something to a connection, then shows how it stands. */
  async function change(connection: PortalConnection, action: typeof bringInRecords) {
    setBusy(connection.id);
    setError(undefined);
    try {
      await action(medplum, connection.id);
      setList(await loadConnections(medplum));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(undefined);
    }
  }

  const memberName = (id: string) => {
    const member = members.find((m) => m.id === id);
    return member ? memberDisplayName(member) : 'Someone no longer in this household';
  };

  const connected = new Set(list?.connections.map((c) => c.memberId));
  const notConnected = members.filter((m) => m.id && !connected.has(m.id));

  return (
    <SettingsSection
      title="Patient portals"
      description="Connect a family member’s patient portal, like MyChart."
    >
      {result && <Alert color={result.color}>{result.text}</Alert>}
      {list && !list.ready && (
        <Text size="sm">
          Not set up on this server yet. Whoever runs your Boshi server can turn it on.
        </Text>
      )}
      {list?.ready && list.sandbox && (
        <Alert color="yellow">
          This is Epic’s test portal, with made-up patients. Connect a made-up family member, not a
          real one.
        </Alert>
      )}
      {list?.connections.map((c) => (
        <ConnectionCard
          key={c.id}
          connection={c}
          memberName={memberName(c.memberId)}
          sandbox={list.sandbox}
          signedIn={Date.parse(c.signInEndsAt) > openedAt}
          busy={busy === c.id}
          disabled={!!busy}
          onBringIn={() => void change(c, bringInRecords)}
          onSignIn={() => void signIn(c.memberId, c.id)}
          onDisconnect={() => void change(c, disconnectPortal)}
        />
      ))}
      {list?.ready && notConnected.length > 0 && (
        <Group>
          <Button
            variant="default"
            disabled={!!busy}
            onClick={() => {
              setChoosing(true);
            }}
          >
            {list.sandbox ? 'Connect a test portal' : 'Connect a portal'}
          </Button>
        </Group>
      )}
      {choosing && (
        <ConnectModal
          members={notConnected}
          sandbox={list?.sandbox === true}
          busy={busy === 'connect'}
          onClose={() => {
            setChoosing(false);
          }}
          onConnect={(memberId) => void signIn(memberId, 'connect')}
        />
      )}
      {error && <Alert color="red">{error}</Alert>}
    </SettingsSection>
  );
}

interface ConnectModalProps {
  /** The members without a connection. */
  members: Patient[];
  sandbox: boolean;
  busy: boolean;
  onClose: () => void;
  onConnect: (memberId: string) => void;
}

/** Asks whose portal it is, and says what happens next. */
function ConnectModal({ members, sandbox, busy, onClose, onConnect }: ConnectModalProps) {
  const [who, setWho] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  return (
    <Modal
      opened
      onClose={onClose}
      title={sandbox ? 'Connect a test portal' : 'Connect a portal'}
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <Stack>
        <Select
          label="Family member"
          placeholder="Choose"
          value={who}
          onChange={setWho}
          error={missing && !who ? 'Choose a family member.' : undefined}
          allowDeselect={false}
          disabled={busy}
          data={members.map((m) => ({ value: m.id ?? '', label: memberDisplayName(m) }))}
        />
        <Text size="sm" c="dimmed">
          You’ll sign in on the portal’s own page, then come back here. Boshi never sees the
          password. No records come in until you’ve checked it’s the right person.
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            loading={busy}
            onClick={() => {
              if (who) {
                onConnect(who);
              } else {
                setMissing(true);
              }
            }}
          >
            Go to sign-in
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
