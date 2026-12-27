import { Accordion, Anchor, Badge, Group, Text } from '@mantine/core';
import { RELEASES_URL, useUpdateStatus, type Release } from '../../settings/updates.ts';
import { SettingsSection } from './SettingsSection.tsx';

const dateText = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** What changed in each version, newest first. Household admins only, like the check itself. */
export function ReleaseNotes() {
  const status = useUpdateStatus();
  if (!status) {
    return null;
  }
  const { enabled, current, newer, releases } = status;
  const badgeFor = (release: Release) =>
    release.version === current ? (
      <Badge color="gray">Your version</Badge>
    ) : release.version === newer?.version ? (
      <Badge>New</Badge>
    ) : undefined;

  return (
    <SettingsSection title="Release notes">
      {releases.length === 0 ? (
        <Text size="sm">
          {enabled
            ? 'Boshi has no releases yet. What’s new in each version will show here.'
            : 'These come with the check for updates, which is turned off on this server.'}
        </Text>
      ) : (
        <Accordion variant="default" defaultValue={releases[0]?.version ?? null}>
          {releases.map((release) => (
            <Accordion.Item key={release.version} value={release.version}>
              <Accordion.Control px={0}>
                <Group gap="sm">
                  <Text size="sm" fw={600}>
                    {release.version}
                  </Text>
                  {release.publishedAt && (
                    <Text size="sm" c="dimmed">
                      {dateText(release.publishedAt)}
                    </Text>
                  )}
                  {badgeFor(release)}
                </Group>
              </Accordion.Control>
              <Accordion.Panel>
                {/* Typed by someone else, so it is only ever text: no formatting, no links. */}
                <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {release.notes || 'No notes for this version.'}
                </Text>
              </Accordion.Panel>
            </Accordion.Item>
          ))}
        </Accordion>
      )}
      <Anchor size="sm" href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
        See all releases on GitHub
      </Anchor>
    </SettingsSection>
  );
}
