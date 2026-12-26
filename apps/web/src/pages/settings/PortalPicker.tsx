import { Button, Group, Input, Stack, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { searchPortals, TEST_PORTAL_ID, type Portal } from '../../portals/connector-api.ts';

const TEST_PORTAL: Portal = { id: TEST_PORTAL_ID, name: 'Epic’s test portal', states: [] };

/** The connector service needs at least this many letters to search. */
const MIN_LETTERS = 2;

/** Which hospital or city matched, and where it is. Big health systems are in many states. */
function details({ match, states }: Portal): string {
  const where =
    states.length > 4
      ? `${states.slice(0, 4).join(', ')} and ${String(states.length - 4)} more`
      : states.join(', ');
  return [match, where].filter(Boolean).join(' · ');
}

interface PortalPickerProps {
  value: Portal | undefined;
  onChange: (portal: Portal | undefined) => void;
  /** Offer Epic's test portal too. */
  testPortal: boolean;
  error: string | undefined;
  disabled: boolean;
}

/** Finds a hospital's or clinic's portal by typing part of its name, or a city. */
export function PortalPicker({ value, onChange, testPortal, error, disabled }: PortalPickerProps) {
  const medplum = useMedplum();
  const [typed, setTyped] = useState('');
  const [text] = useDebouncedValue(typed.trim(), 300);
  const [found, setFound] = useState<{ text: string; portals?: Portal[]; error?: string }>();

  useEffect(() => {
    if (text.length < MIN_LETTERS) {
      return;
    }
    let cancelled = false;
    searchPortals(medplum, text)
      .then((portals) => {
        if (!cancelled) {
          setFound({ text, portals });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setFound({
            text,
            error: err instanceof Error ? err.message : 'The search didn’t work. Please try again.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, text]);

  if (value) {
    return (
      <Input.Wrapper label="Hospital or clinic" labelElement="div">
        <Group justify="space-between" wrap="nowrap">
          <div>
            <Text>{value.name}</Text>
            <Text size="sm" c="dimmed">
              {value.id === TEST_PORTAL_ID ? 'Made-up patients' : details(value)}
            </Text>
          </div>
          <Button
            variant="default"
            size="xs"
            disabled={disabled}
            aria-label="Change hospital or clinic"
            onClick={() => {
              onChange(undefined);
            }}
          >
            Change
          </Button>
        </Group>
      </Input.Wrapper>
    );
  }

  // Earlier results stay until the new ones are in, so the list doesn't flicker while typing.
  const shown = typed.trim().length < MIN_LETTERS ? undefined : found;
  return (
    <Stack gap="xs">
      <TextInput
        label="Hospital or clinic"
        description="Type part of its name, or a city. Only portals that use Epic’s MyChart are listed."
        placeholder="Search"
        type="search"
        autoComplete="off"
        value={typed}
        onChange={(event) => {
          setTyped(event.currentTarget.value);
        }}
        error={error}
        disabled={disabled}
      />
      <div role="status">
        {shown?.error && (
          <Text size="sm" c="red">
            {shown.error}
          </Text>
        )}
        {shown?.portals?.length === 0 && (
          <Text size="sm" c="dimmed">
            Nothing found for “{shown.text}”. Try fewer letters, or the name on the portal’s sign-in
            page.
          </Text>
        )}
      </div>
      {!!shown?.portals?.length && (
        <Stack
          gap={4}
          mah={280}
          role="group"
          aria-label="Hospitals and clinics found"
          style={{ overflowY: 'auto' }}
        >
          {shown.portals.map((portal) => (
            <PortalButton
              key={portal.id}
              name={portal.name}
              details={details(portal)}
              disabled={disabled}
              onClick={() => {
                onChange(portal);
              }}
            />
          ))}
        </Stack>
      )}
      {testPortal && (
        <PortalButton
          name={TEST_PORTAL.name}
          details="Made-up patients, for trying Boshi out"
          disabled={disabled}
          onClick={() => {
            onChange(TEST_PORTAL);
          }}
        />
      )}
    </Stack>
  );
}

interface PortalButtonProps {
  name: string;
  details: string;
  disabled: boolean;
  onClick: () => void;
}

function PortalButton({ name, details, disabled, onClick }: PortalButtonProps) {
  return (
    <Button
      variant="default"
      justify="flex-start"
      fullWidth
      h="auto"
      py="xs"
      style={{ flexShrink: 0 }}
      styles={{ label: { whiteSpace: 'normal', textAlign: 'left' } }}
      disabled={disabled}
      onClick={onClick}
    >
      <span>
        <Text span display="block" size="sm">
          {name}
        </Text>
        <Text span display="block" size="xs" c="dimmed">
          {details}
        </Text>
      </span>
    </Button>
  );
}
