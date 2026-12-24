import { Anchor, Code, Table, Text } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { BOSHI_WEB_VERSION, getMedplumVersion } from '../../settings/serverInfo.ts';
import { SettingsSection } from './SettingsSection.tsx';

/** Versions, and how to update (ADR-025). */
export function AboutServer() {
  const medplum = useMedplum();
  const [medplumVersion, setMedplumVersion] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    getMedplumVersion(medplum)
      .then((version) => {
        if (!cancelled) {
          setMedplumVersion(version ?? 'Unknown');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMedplumVersion('Unknown');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  return (
    <SettingsSection title="About this server">
      <Table variant="vertical" layout="fixed" withTableBorder={false}>
        <Table.Tbody>
          <Table.Tr>
            <Table.Th w="55%">Boshi web app</Table.Th>
            <Table.Td>{BOSHI_WEB_VERSION}</Table.Td>
          </Table.Tr>
          <Table.Tr>
            <Table.Th>Medplum server</Table.Th>
            <Table.Td>{medplumVersion ?? 'Checking…'}</Table.Td>
          </Table.Tr>
        </Table.Tbody>
      </Table>
      <div>
        <Text fw={600} size="sm">
          Updating
        </Text>
        <Text size="sm">
          Updates are run on the computer that hosts Boshi, not from this page. A one-step{' '}
          <Code>boshi update</Code> command is planned: it will back up your data, then update
          everything in the right order. Until it's ready, see the upgrade notes in{' '}
          <Code>deploy/README.md</Code>, and back up your data first.
        </Text>
      </div>
      <Text size="sm">
        Boshi is open-source software built on other open-source projects.{' '}
        <Anchor href="/licenses.txt" target="_blank" rel="noopener">
          Open-source licences
        </Anchor>
      </Text>
    </SettingsSection>
  );
}
