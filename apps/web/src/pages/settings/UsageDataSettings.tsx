import { Alert, Loader, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { loadUsageStatus, type UsageStatus } from '../../settings/usage.ts';
import { UsageDataDetails, UsageDataSwitch } from '../../settings/UsageDataDetails.tsx';
import { householdAllowsUsageData, saveUsageData } from '../../settings/usageData.ts';
import { SettingsSection } from './SettingsSection.tsx';

const description =
  "Anonymous usage data helps Boshi's makers learn what works and what breaks. It never includes health information.";

/** The household's usage-data choice (ADR-021), with exactly what is and isn't sent. */
export function UsageDataSettings({ canEdit }: { canEdit: boolean }) {
  const medplum = useMedplum();
  const projectId = medplum.getProject()?.id;
  const [on, setOn] = useState<boolean>();
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  // Only for admins, and not shown if Boshi's accounts service isn't answering.
  const [status, setStatus] = useState<UsageStatus>();

  // Asked again after a change: turning usage data off makes the server forget what it kept.
  useEffect(() => {
    if (!canEdit || saving) {
      return undefined;
    }
    let cancelled = false;
    loadUsageStatus(medplum)
      .then((loaded) => {
        if (!cancelled) {
          setStatus(loaded);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum, canEdit, saving]);

  useEffect(() => {
    if (!projectId) {
      return undefined;
    }
    let cancelled = false;
    // auth/me's copy of the project has no extensions, so read the full Project.
    medplum
      .readResource('Project', projectId, { cache: 'no-cache' })
      .then((project) => {
        if (!cancelled) {
          setOn(householdAllowsUsageData(project));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, projectId]);

  async function change(value: boolean) {
    const before = on;
    setOn(value);
    setSaving(true);
    try {
      await saveUsageData(medplum, value);
      notifications.show({
        message: value ? 'Usage data turned on.' : 'Usage data turned off. Nothing will be sent.',
      });
    } catch (err) {
      setOn(before);
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : 'Could not save your choice.',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection title="Usage data" description={description}>
      {on === undefined && !loadError && <Loader size="sm" />}
      {loadError && (
        <>
          {canEdit && (
            <Alert color="red">Could not load this setting. Please try again later.</Alert>
          )}
          <UsageDataDetails />
        </>
      )}
      {status?.serverAllows === false && (
        <Alert color="gray">
          Turned off for this whole server by whoever runs it. Nothing is sent, whatever is chosen
          here.
        </Alert>
      )}
      {on !== undefined && (
        <UsageDataSwitch
          checked={on}
          disabled={!canEdit || saving}
          status={status}
          onChange={(value) => void change(value)}
        />
      )}
      {!canEdit && (
        <Text size="sm" c="dimmed">
          Only a household admin can change this.
        </Text>
      )}
    </SettingsSection>
  );
}
