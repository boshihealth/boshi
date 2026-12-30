import type { Feature } from '@boshi/usage';
import { Alert, Button, Group, Select, Stack, Text } from '@mantine/core';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Modal } from '../../components/Popup.tsx';
import { memberDisplayName } from '../../household.ts';
import { useMembers } from '../../members/MembersContext.tsx';
import { myPatientId } from '../../households/linked.ts';
import {
  bringInRecords,
  disconnectPortal,
  loadConnections,
  openPortal,
  setNightlyUpdates,
  startConnection,
  TEST_PORTAL_ID,
  type ConnectionList,
  type Portal,
  type PortalChoice,
  type PortalConnection,
} from '../../portals/connector-api.ts';
import { ConnectionCard } from './ConnectionCard.tsx';
import { PortalPicker } from './PortalPicker.tsx';
import { SettingsSection } from './SettingsSection.tsx';
import { countUse } from '../../settings/usage.ts';
import { canChangeSettings } from '../../settings/household.ts';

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

/**
 * Connecting members to their patient portals: any member for a household admin, and only their
 * own record for anyone else.
 */
export function PatientPortals() {
  const medplum = useMedplum();
  const { members = [] } = useMembers();
  const own = canChangeSettings(medplum) ? undefined : myPatientId(medplum);
  const choices = own ? members.filter((m) => m.id === own) : members;
  const [params, setParams] = useSearchParams();
  // Kept after the address is cleaned up, so reloading the page doesn't say it again.
  const [result] = useState(() => RESULTS[params.get('portal') ?? '']);
  const [openedAt] = useState(() => Date.now());
  const [list, setList] = useState<ConnectionList>();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string>();
  // `at`: the connection it is about, so it shows next to the button that was used.
  const [error, setError] = useState<{ text: string; at?: string }>();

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
          setError({ text: errorText(err) });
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
  async function signIn(choice: PortalChoice, busyWith: string) {
    setBusy(busyWith);
    setError(undefined);
    try {
      // Leaves Boshi; the button stays busy until the portal's page opens.
      const portal = await startConnection(medplum, choice);
      countUse('settings.portal-connect');
      openPortal(portal);
    } catch (err) {
      setChoosing(false);
      setError({ text: errorText(err), at: busyWith });
      setBusy(undefined);
    }
  }

  /** Does something to a connection, then shows how it stands. */
  async function change(
    connection: PortalConnection,
    feature: Feature,
    action: typeof bringInRecords,
  ) {
    setBusy(connection.id);
    setError(undefined);
    try {
      await action(medplum, connection.id);
      countUse(feature);
      setList(await loadConnections(medplum));
    } catch (err) {
      setError({ text: errorText(err), at: connection.id });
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
      description={
        own
          ? 'Connect your own patient portal, like MyChart.'
          : 'Connect a family member’s patient portal, like MyChart.'
      }
    >
      {result && <Alert color={result.color}>{result.text}</Alert>}
      {list && !list.ready && (
        <Text size="sm">
          Not set up on this server yet. Whoever runs your Boshi server can turn it on.
        </Text>
      )}
      {list?.connections.map((c) => (
        <Stack key={c.id} gap="xs">
          <ConnectionCard
            connection={c}
            memberName={memberName(c.memberId)}
            signedIn={!c.signInEnded && (c.staysSignedIn || Date.parse(c.signInEndsAt) > openedAt)}
            busy={busy === c.id}
            disabled={!!busy}
            onBringIn={() => void change(c, 'settings.portal-update', bringInRecords)}
            onNightly={(on) =>
              void change(c, 'settings.portal-nightly', (client, id) =>
                setNightlyUpdates(client, id, on),
              )
            }
            onSignIn={() => void signIn({ connectionId: c.id }, c.id)}
            onDisconnect={() => void change(c, 'settings.portal-disconnect', disconnectPortal)}
          />
          {error?.at === c.id && <Alert color="red">{error.text}</Alert>}
        </Stack>
      ))}
      {list?.ready && choices.length > 0 && (
        <Group>
          <Button
            variant="default"
            disabled={!!busy}
            onClick={() => {
              setChoosing(true);
            }}
          >
            Connect a portal
          </Button>
        </Group>
      )}
      {choosing && list && (
        <ConnectModal
          members={choices}
          only={own}
          list={list}
          busy={busy === 'connect'}
          onClose={() => {
            setChoosing(false);
          }}
          onConnect={(memberId, portalId) => void signIn({ memberId, portalId }, 'connect')}
        />
      )}
      {error && !list?.connections.some((c) => c.id === error.at) && (
        <Alert color="red">{error.text}</Alert>
      )}
    </SettingsSection>
  );
}

interface ConnectModalProps {
  members: Patient[];
  /** The one member this person may connect, if they aren't an admin. */
  only: string | undefined;
  list: ConnectionList;
  busy: boolean;
  onClose: () => void;
  onConnect: (memberId: string, portalId: string) => void;
}

/** Asks whose portal it is and which one, and says what happens next. */
function ConnectModal({ members, only, list, busy, onClose, onConnect }: ConnectModalProps) {
  const [who, setWho] = useState<string | null>(only ?? null);
  const [portal, setPortal] = useState<Portal>();
  const [missing, setMissing] = useState(false);
  const isTest = portal?.id === TEST_PORTAL_ID;
  const notSetUp = !!portal && !isTest && !list.realPortals;
  return (
    <Modal
      opened
      onClose={onClose}
      title="Connect a portal"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <Stack>
        {!only && (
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
        )}
        <PortalPicker
          value={portal}
          onChange={setPortal}
          testPortal={list.testPortal}
          error={missing && !portal ? 'Choose a hospital or clinic.' : undefined}
          disabled={busy}
        />
        {isTest && (
          <Alert color="yellow">
            Its patients are made up. Connect a made-up family member, not a real one.
          </Alert>
        )}
        {notSetUp ? (
          <Alert color="yellow">
            Real patient portals aren’t set up on this server yet. Whoever runs your Boshi server
            can turn them on.
          </Alert>
        ) : (
          <Text size="sm" c="dimmed">
            You’ll sign in on the portal’s own page, then come back here. Boshi never sees the
            password. No records come in until you’ve checked it’s the right person. Household
            admins, and anyone else given access, can see the records it brings in.
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={notSetUp}
            onClick={() => {
              if (who && portal) {
                onConnect(who, portal.id);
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
