import { Checkbox, Radio, Stack, Text } from '@mantine/core';
import type { Patient } from '@medplum/fhirtypes';
import { memberDisplayName } from '../household.ts';
import type { Sharing } from './sharing.ts';

interface SharingFieldsProps {
  /** Everyone in the family. */
  patients: readonly Patient[];
  value: Sharing;
  onChange: (value: Sharing) => void;
  /** Their own record, which they always see. */
  ownPatientId?: string | undefined;
  /** First name, for the labels ("Which members can Jane see?"). */
  name: string;
}

/** "Everyone in the family" or "Only some members", with a checkbox per member. */
export function SharingFields({
  patients,
  value,
  onChange,
  ownPatientId,
  name,
}: SharingFieldsProps) {
  const chosen = value.kind === 'some' ? value.patientIds : [];
  return (
    <Stack gap="xs">
      <Radio.Group
        label={`Which family members can ${name} see?`}
        value={value.kind}
        onChange={(kind) => {
          onChange(kind === 'some' ? { kind: 'some', patientIds: chosen } : { kind: 'everyone' });
        }}
      >
        <Stack gap="xs" mt="xs">
          <Radio
            value="everyone"
            label="Everyone in the family"
            description="Including anyone added later."
          />
          <Radio value="some" label="Only some members" />
        </Stack>
      </Radio.Group>
      {value.kind === 'some' && (
        <Stack gap="xs" pl="xl">
          {patients.map((patient) => {
            const id = patient.id ?? '';
            const own = id === ownPatientId;
            return (
              <Checkbox
                key={id}
                label={memberDisplayName(patient)}
                description={own ? 'Their own record, always shown' : undefined}
                checked={own || chosen.includes(id)}
                disabled={own}
                onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  onChange({
                    kind: 'some',
                    patientIds: checked ? [...chosen, id] : chosen.filter((p) => p !== id),
                  });
                }}
              />
            );
          })}
          <Text size="xs" c="dimmed">
            Members you add later stay hidden from {name} until you tick them here.
          </Text>
        </Stack>
      )}
    </Stack>
  );
}
