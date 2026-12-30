import { Alert, Anchor, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { memberDisplayName } from '../household.ts';
import { myPatientId } from '../households/linked.ts';
import { useMembers } from '../members/MembersContext.tsx';
import { loadConnections } from '../portals/connector-api.ts';
import { canChangeSettings } from '../settings/household.ts';

/**
 * A portal sign-in often lasts only an hour, so that it has ended is no news: what matters is that
 * records are getting old. It is news when Boshi stayed signed in, because nightly updates stop.
 */
const OLD_AFTER_DAYS = 30;

interface OldRecords {
  id: string;
  memberId: string;
  portalName: string;
  /** ISO date-time of the last update. Missing when what is needed is a new portal sign-in. */
  at?: string;
}

/**
 * Says whose portal records are old, or need a new portal sign-in: the whole household's to an
 * admin, and to anyone else only their own (the connector service sends nothing more).
 */
export function PortalUpdates() {
  const medplum = useMedplum();
  const { members = [] } = useMembers();
  const [old, setOld] = useState<OldRecords[]>([]);
  const mayHavePortals = canChangeSettings(medplum) || !!myPatientId(medplum);

  useEffect(() => {
    if (!mayHavePortals) {
      return;
    }
    let cancelled = false;
    loadConnections(medplum)
      .then(({ connections }) => {
        const oldest = Date.now() - OLD_AFTER_DAYS * 24 * 60 * 60_000;
        if (!cancelled) {
          setOld(
            connections.flatMap(({ id, memberId, portalName, syncing, lastSync, signInEnded }) => {
              if (signInEnded) {
                return [{ id, memberId, portalName }];
              }
              return !syncing && lastSync && Date.parse(lastSync.at) < oldest
                ? [{ id, memberId, portalName, at: lastSync.at }]
                : [];
            }),
          );
        }
      })
      // Settings says when portals can't be reached; Home works without them.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum, mayHavePortals]);

  const lines = old.flatMap(({ id, memberId, portalName, at }) => {
    const member = members.find((m) => m.id === memberId);
    const news = at
      ? `last updated ${new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' })}`
      : 'sign in again to get new records';
    return member ? [{ id, text: `${memberDisplayName(member)}, ${portalName}: ${news}` }] : [];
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
        Update them in Settings
      </Anchor>
    </Alert>
  );
}
