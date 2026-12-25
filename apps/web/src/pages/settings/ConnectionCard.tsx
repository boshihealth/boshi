import { Alert, Button, Group, Modal, Progress, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import type { PortalConnection, SyncResult } from '../../portals/connector-api.ts';

/** Plain names for the kinds of records a portal has. */
const KINDS: Record<string, string> = {
  AllergyIntolerance: 'allergies',
  CarePlan: 'care plans',
  CareTeam: 'care teams',
  Condition: 'conditions',
  Coverage: 'insurance',
  Device: 'implants and devices',
  DiagnosticReport: 'test reports',
  DocumentReference: 'documents',
  Encounter: 'visits',
  Goal: 'goals',
  Immunization: 'vaccines',
  Location: 'places',
  Medication: 'medicines',
  MedicationDispense: 'pharmacy fills',
  MedicationRequest: 'medicines',
  Observation: 'test results and measurements',
  Organization: 'clinics',
  Practitioner: 'doctors',
  PractitionerRole: 'doctors',
  Procedure: 'procedures',
  ServiceRequest: 'orders and referrals',
  Specimen: 'lab samples',
};

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const kinds = (result: SyncResult, ...reasons: SyncResult['problems'][number]['reason'][]) =>
  [
    ...new Set(
      result.problems
        .filter((p) => reasons.includes(p.reason))
        .map((p) => KINDS[p.type] ?? 'other records'),
    ),
  ].join(', ');

interface ConnectionCardProps {
  connection: PortalConnection;
  memberName: string;
  /** Epic's test portal: the records are made up. */
  sandbox: boolean;
  /** Whether the portal's sign-in still works. */
  signedIn: boolean;
  busy: boolean;
  disabled: boolean;
  onBringIn: () => void;
  onDisconnect: () => void;
}

/** One member's connection: whose it is, bringing records in, and how that went. */
export function ConnectionCard({
  connection: c,
  memberName,
  sandbox,
  signedIn,
  busy,
  disabled,
  onBringIn,
  onDisconnect,
}: ConnectionCardProps) {
  const [asking, setAsking] = useState(false);
  return (
    <Stack gap="xs">
      <div>
        <Text fw={600}>{memberName}</Text>
        <Text size="sm" c="dimmed">
          {c.portalName}
          {c.patientName && `, signed in as ${c.patientName}`}
        </Text>
        <Text size="sm" c="dimmed">
          {signedIn
            ? `Sign-in lasts until ${dateTime(c.signInEndsAt)}`
            : 'Sign-in ended. Connect again to bring in records.'}
        </Text>
      </div>
      {c.syncing ? (
        <SyncingNow syncing={c.syncing} />
      ) : (
        <>
          {c.syncFailed && (
            <Alert color="red">
              Bringing in records stopped before it finished. What was saved is kept; try again to
              get the rest.
            </Alert>
          )}
          {c.lastSync && <LastSync result={c.lastSync} />}
        </>
      )}
      <Group gap="xs">
        {signedIn && !c.syncing && (
          <Button
            size="xs"
            loading={busy}
            disabled={disabled}
            aria-label={`Bring in records for ${memberName}`}
            onClick={() => {
              setAsking(true);
            }}
          >
            Bring in records
          </Button>
        )}
        <Button
          variant="default"
          size="xs"
          disabled={disabled}
          aria-label={`Disconnect ${memberName}`}
          onClick={onDisconnect}
        >
          Disconnect
        </Button>
      </Group>
      <Modal
        opened={asking}
        onClose={() => {
          setAsking(false);
        }}
        title={`Bring in records for ${memberName}?`}
      >
        <Stack>
          <Text>
            {sandbox
              ? `This adds ${c.patientName ?? 'the test patient'}’s made-up records to ${memberName}. Only do this for a made-up family member.`
              : `This adds ${c.patientName ?? 'this person'}’s records from ${c.portalName} to ${memberName}.`}
          </Text>
          <Text>Records from a portal can’t be removed later, only hidden.</Text>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => {
                setAsking(false);
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                setAsking(false);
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
          The sign-in ended before everything came in. Connect again for the rest.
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
