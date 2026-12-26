import { Alert, Button, Group, Progress, Stack, Switch, Text } from '@mantine/core';
import { useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { ConfirmRemoveModal } from '../../components/ConfirmRemoveModal.tsx';
import type { PortalConnection, SyncResult } from '../../portals/connector-api.ts';
import { kindsOf } from '../../transfer/record-kinds.ts';

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const kinds = (result: SyncResult, ...reasons: SyncResult['problems'][number]['reason'][]) =>
  kindsOf(result.problems.filter((p) => reasons.includes(p.reason)).map((p) => p.type));

interface ConnectionCardProps {
  connection: PortalConnection;
  memberName: string;
  /** Whether the portal's sign-in still works. */
  signedIn: boolean;
  busy: boolean;
  disabled: boolean;
  onBringIn: () => void;
  onNightly: (on: boolean) => void;
  onSignIn: () => void;
  onDisconnect: () => void;
}

/** One member's connection: whose it is, bringing records in, and how that went. */
export function ConnectionCard({
  connection: c,
  memberName,
  signedIn,
  busy,
  disabled,
  onBringIn,
  onNightly,
  onSignIn,
  onDisconnect,
}: ConnectionCardProps) {
  const [asking, setAsking] = useState<'bring-in' | 'disconnect'>();
  const close = () => {
    setAsking(undefined);
  };
  const person = c.patientName ?? (c.sandbox ? 'the test patient' : 'this person');
  return (
    <Stack gap="xs">
      <div>
        <Text fw={600}>{memberName}</Text>
        <Text size="sm" c="dimmed">
          {c.portalName}
          {c.patientName && `, signed in as ${c.patientName}`}
        </Text>
        <Text size="sm" c="dimmed">
          {c.approved
            ? c.staysSignedIn
              ? c.nightly
                ? 'Stays signed in. New records come in every night.'
                : 'Stays signed in. Choose Update now to get new records.'
              : c.signInEnded
                ? 'The portal sign-in has ended. Sign in again to get new records.'
                : 'Updates each time you sign in to the portal.'
            : signedIn
              ? `Is ${person} the right person? If so, bring in the records.`
              : 'No records yet. Sign in again to bring them in.'}
        </Text>
      </div>
      {c.syncing ? (
        <SyncingNow syncing={c.syncing} />
      ) : (
        <>
          {c.syncFailed && (
            <Alert color="red">
              Bringing in records stopped before it finished. What was saved is kept;{' '}
              {!signedIn
                ? 'sign in again to get the rest.'
                : c.staysSignedIn && c.nightly
                  ? 'Boshi tries again by itself, or choose Update now.'
                  : 'try again to get the rest.'}
            </Alert>
          )}
          {c.lastSync && <LastSync result={c.lastSync} />}
        </>
      )}
      {c.approved && c.staysSignedIn && (
        <Switch
          label="Update every night"
          aria-label={`Update every night for ${memberName}, ${c.portalName}`}
          checked={c.nightly}
          disabled={disabled}
          onChange={(e) => {
            onNightly(e.currentTarget.checked);
          }}
        />
      )}
      <Group gap="xs">
        {!signedIn && !c.syncing && (
          <Button
            size="xs"
            loading={busy}
            disabled={disabled}
            aria-label={`Sign in again for ${memberName}, ${c.portalName}`}
            onClick={onSignIn}
          >
            Sign in again
          </Button>
        )}
        {signedIn && !c.syncing && (
          <Button
            size="xs"
            loading={busy}
            disabled={disabled}
            aria-label={`${c.approved ? 'Update now' : 'Bring in records'} for ${memberName}, ${c.portalName}`}
            onClick={() => {
              if (c.approved) {
                onBringIn();
              } else {
                setAsking('bring-in');
              }
            }}
          >
            {c.approved ? 'Update now' : 'Bring in records'}
          </Button>
        )}
        <Button
          variant="default"
          size="xs"
          disabled={disabled}
          aria-label={`Disconnect ${memberName} from ${c.portalName}`}
          onClick={() => {
            setAsking('disconnect');
          }}
        >
          Disconnect
        </Button>
      </Group>
      {asking === 'disconnect' && (
        <ConfirmRemoveModal
          title={`Disconnect ${memberName} from ${c.portalName}?`}
          confirmLabel="Disconnect"
          onClose={close}
          onConfirm={() => {
            close();
            onDisconnect();
          }}
        >
          {`Boshi forgets the sign-in to ${c.portalName}. Records already in Boshi stay.`}
        </ConfirmRemoveModal>
      )}
      <Modal
        opened={asking === 'bring-in'}
        onClose={close}
        title={`Bring in records for ${memberName}?`}
      >
        <Stack>
          <Text>
            {c.sandbox
              ? `This adds ${person}’s made-up records to ${memberName}. Only do this for a made-up family member.`
              : `This adds ${person}’s records from ${c.portalName} to ${memberName}.`}
          </Text>
          <Text>Records from a portal can’t be removed later, only hidden.</Text>
          <Text>
            {c.staysSignedIn
              ? 'After this, new records come in every night. You can turn that off.'
              : 'After this, new records come in each time you sign in to the portal.'}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                close();
                onBringIn();
              }}
            >
              Bring in
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function SyncingNow({ syncing }: { syncing: NonNullable<PortalConnection['syncing']> }) {
  const { step, done = 0, total = 0 } = syncing;
  return (
    <Stack gap={4}>
      <Text size="sm">
        {step === 'reading'
          ? 'Reading records from the portal…'
          : `Saving records: ${String(done)} of ${String(total)}`}
      </Text>
      <Progress
        animated
        value={step === 'reading' || total === 0 ? 5 : (done / total) * 100}
        aria-label="Bringing in records"
      />
      <Text size="xs" c="dimmed">
        This can take a few minutes. You can leave this page.
      </Text>
    </Stack>
  );
}

function LastSync({ result }: { result: SyncResult }) {
  const notShared = kinds(result, 'not-available');
  const later = kinds(result, 'failed', 'file-missing');
  const refused = kinds(result, 'not-saved');
  return (
    <div>
      <Text size="sm">
        {dateTime(result.at)}: {result.added} added, {result.updated} updated, {result.unchanged}{' '}
        already up to date.
      </Text>
      {result.signInEnded && (
        <Text size="sm">
          The sign-in ended before everything came in. Sign in again for the rest.
        </Text>
      )}
      {later && <Text size="sm">Some didn’t come through. Try again later for: {later}.</Text>}
      {refused && <Text size="sm">Boshi couldn’t save some of these: {refused}.</Text>}
      {notShared && (
        <Text size="sm" c="dimmed">
          The portal doesn’t share: {notShared}.
        </Text>
      )}
    </div>
  );
}
