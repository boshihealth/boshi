import { Alert, Button, Group, Select, Stack, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { memberDisplayName } from '../../household.ts';
import { useMembers } from '../../members/MembersContext.tsx';
import {
  disconnectPortal,
  loadConnections,
  openPortal,
  startConnection,
  type ConnectionList,
  type PortalConnection,
} from '../../portals/connector-api.ts';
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

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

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

  async function disconnect(connection: PortalConnection) {
    setBusy(connection.id);
    setError(undefined);
    try {
      await disconnectPortal(medplum, connection.id);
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
          This is Epic’s test portal, with made-up patients. It checks that signing in works; no
          records are brought into Boshi yet. Use a made-up family member.
        </Alert>
      )}
      {list?.connections.map((c) => (
        <Group key={c.id} justify="space-between" wrap="nowrap">
          <div>
            <Text fw={600}>{memberName(c.memberId)}</Text>
            <Text size="sm" c="dimmed">
              {c.portalName}
              {c.patientName && `, signed in as ${c.patientName}`}
            </Text>
            {c.signInEndsAt && (
              <Text size="sm" c="dimmed">
                {Date.parse(c.signInEndsAt) > openedAt ? 'Sign-in lasts until' : 'Sign-in ended'}{' '}
                {dateTime(c.signInEndsAt)}
              </Text>
            )}
          </div>
          <Button
            variant="default"
            size="xs"
            loading={busy === c.id}
            disabled={!!busy}
            aria-label={`Disconnect ${memberName(c.memberId)}`}
            onClick={() => void disconnect(c)}
          >
            Disconnect
          </Button>
        </Group>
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
