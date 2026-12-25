import { Alert, Button, Group, Select, Stack, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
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
  const [who, setWho] = useState<string | null>(null);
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

  async function connect() {
    if (!who) {
      setError('Choose a family member.');
      return;
    }
    setBusy('connect');
    setError(undefined);
    try {
      // Leaves Boshi; the button stays busy until the portal's page opens.
      openPortal(await startConnection(medplum, who));
    } catch (err) {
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
          onDisconnect={() => void change(c, disconnectPortal)}
        />
      ))}
      {list?.ready && (
        <Stack gap="sm">
          <Select
            label="Family member"
            placeholder="Choose"
            value={who}
            onChange={setWho}
            allowDeselect={false}
            data={members.map((m) => ({ value: m.id ?? '', label: memberDisplayName(m) }))}
          />
          <Group>
            <Button loading={busy === 'connect'} disabled={!!busy} onClick={() => void connect()}>
              {list.sandbox ? 'Connect test portal' : 'Connect portal'}
            </Button>
          </Group>
        </Stack>
      )}
      {error && <Alert color="red">{error}</Alert>}
    </SettingsSection>
  );
}
