import { Alert, Anchor, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';
import { loadConnections } from '../portals/connector-api.ts';
import { canChangeSettings } from '../settings/household.ts';

/**
 * A portal sign-in often lasts only an hour, so that it has ended is no news. What matters is that
 * records are getting old.
 */
const OLD_AFTER_DAYS = 30;

interface OldRecords {
  id: string;
  memberId: string;
  portalName: string;
  /** ISO date-time of the last update. */
  at: string;
}

/** Tells household admins whose portal records haven't been updated for a while. */
export function PortalUpdates() {
  const medplum = useMedplum();
  const { members = [] } = useMembers();
  const [old, setOld] = useState<OldRecords[]>([]);
  const admin = canChangeSettings(medplum);

  useEffect(() => {
    if (!admin) {
      return;
    }
    let cancelled = false;
    loadConnections(medplum)
      .then(({ connections }) => {
        const oldest = Date.now() - OLD_AFTER_DAYS * 24 * 60 * 60_000;
        if (!cancelled) {
          setOld(
            connections.flatMap(({ id, memberId, portalName, syncing, lastSync }) =>
              !syncing && lastSync && Date.parse(lastSync.at) < oldest
                ? [{ id, memberId, portalName, at: lastSync.at }]
                : [],
            ),
          );
        }
      })
      // Settings says when portals can't be reached; Home works without them.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum, admin]);

  const lines = old.flatMap(({ id, memberId, portalName, at }) => {
    const member = members.find((m) => m.id === memberId);
    const date = new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });
    return member
      ? [{ id, text: `${memberDisplayName(member)}, ${portalName}: last updated ${date}` }]
      : [];
  });
  if (lines.length === 0) {
    return null;
  }
  return (
    <Alert color="yellow" title="Portal records may be out of date">
      {lines.map((line) => (
        <Text key={line.id} size="sm">
          {line.text}
        </Text>
      ))}
      <Anchor component={Link} to="/settings" size="sm">
        Sign in to update them in Settings
      </Anchor>
    </Alert>
  );
}
