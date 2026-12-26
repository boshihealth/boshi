import { Alert, Button, Stack, Text } from '@mantine/core';
import { IconHistory } from '@tabler/icons-react';
import { useState } from 'react';
import { formatRecordDate } from '../member/records.ts';
import type { FactChange, RecordChanges, VersionChange } from '../member/versions.ts';
import { surfaces } from '../theme.ts';

interface EarlierVersionsProps<T> {
  /** Reads the record's versions; only called when someone asks. */
  load: () => Promise<RecordChanges<T>>;
  /** Documents: opens the version a change replaced. */
  onOpen?: (change: VersionChange<T>) => void;
  /** Whether there is a file to open in that version. */
  canOpen?: (version: T) => boolean;
}

/** What a record said before, and when it changed. Mount with a `key` per record. */
export function EarlierVersions<T>({ load, onOpen, canOpen }: EarlierVersionsProps<T>) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [found, setFound] = useState<RecordChanges<T>>();

  function show() {
    setLoading(true);
    setFailed(false);
    load()
      .then(setFound)
      .catch(() => {
        setFailed(true);
      })
      .finally(() => {
        setLoading(false);
      });
  }

  if (!found) {
    return (
      <Stack gap="xs" align="flex-start">
        {failed && (
          <Text size="sm" c="red">
            We couldn't load the earlier versions. Check your connection and try again.
          </Text>
        )}
        <Button
          variant="subtle"
          size="compact-sm"
          leftSection={<IconHistory size={16} aria-hidden />}
          loading={loading}
          onClick={show}
        >
          See earlier versions
        </Button>
      </Stack>
    );
  }

  const first = formatRecordDate(found.firstSaved);
  return (
    <Stack gap="xs" component="section" aria-label="Earlier versions">
      <Text size="xs" c="dimmed" fw={600}>
        Earlier versions
      </Text>
      {found.changes.map((change, i) => (
        <Stack
          key={`${change.at}-${String(i)}`}
          gap={6}
          pl="sm"
          style={{ borderLeft: `2px solid ${surfaces.border}` }}
        >
          <Text size="sm" fw={600}>
            Changed {formatRecordDate(change.at)}
          </Text>
          {change.facts.map((fact) => (
            <Fact key={fact.label} fact={fact} />
          ))}
          {change.fileChanged && <Text size="sm">A new copy of the file was saved.</Text>}
          {onOpen && (canOpen?.(change.before) ?? true) && (
            <Button
              variant="light"
              size="compact-sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => {
                onOpen(change);
              }}
            >
              Open the version before this
            </Button>
          )}
        </Stack>
      ))}
      {found.changes.length === 0 && (
        <Alert color="gray">Nothing Boshi shows here has changed since it was first saved.</Alert>
      )}
      {first && (
        <Text size="sm" c="dimmed">
          First saved in Boshi {first}
        </Text>
      )}
    </Stack>
  );
}

function Fact({ fact: { label, before, after } }: { fact: FactChange }) {
  const wrap = { whiteSpace: 'pre-line', overflowWrap: 'anywhere' } as const;
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      {before !== undefined && (
        <Text size="sm" style={wrap}>
          Before: {before}
        </Text>
      )}
      <Text size="sm" style={wrap}>
        {before === undefined ? 'Added' : 'After'}: {after ?? 'nothing'}
      </Text>
    </div>
  );
}
