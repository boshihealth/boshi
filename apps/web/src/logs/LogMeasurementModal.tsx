import { Button, Group, NumberInput, SegmentedControl, Stack } from '@mantine/core';
import { DateTimePicker } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import type { Observation } from '@medplum/fhirtypes';
import { useMedplum, useMedplumProfile } from '@medplum/react-hooks';
import { Modal } from '../components/Popup.tsx';
import { profileReference } from '../home/profile.ts';
import { useState } from 'react';
import { parsePickerDateTime, toPickerDateTime } from '../home/dates.ts';
import { MemberPicker } from '../home/MemberPicker.tsx';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';
import {
  buildMeasurement,
  measurementInput,
  readPreferredUnit,
  storePreferredUnit,
  unitOf,
  validateValue,
  withMeasurement,
  type MeasurementType,
} from './measurements.ts';
import { countUse } from '../settings/usage.ts';

interface LogMeasurementModalProps {
  type: MeasurementType;
  opened: boolean;
  onClose: () => void;
  onSaved?: (observation: Observation) => void;
  /** The member, when already known (the Logs tab). Without it, the form asks who it's for (Home). */
  patientId?: string | undefined;
  /** Who to pre-select when asking. */
  defaultPatientId?: string | undefined;
  /** An entry to correct; leave out to log a new one. */
  observation?: Observation | undefined;
}

/** The form for logging one measurement, e.g. a weight. Used by the Logs tab and Home's shortcuts. */
export function LogMeasurementModal(props: LogMeasurementModalProps) {
  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title={props.observation ? `Edit ${props.type.label.toLowerCase()}` : props.type.actionLabel}
    >
      {/* Mounted only while open, so each time starts fresh (now, empty value). */}
      {props.opened && <LogMeasurementForm {...props} />}
    </Modal>
  );
}

function LogMeasurementForm({
  type,
  onClose,
  onSaved,
  patientId,
  defaultPatientId,
  observation,
}: LogMeasurementModalProps) {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  const { members } = useMembers();
  const [who, setWho] = useState(patientId ?? defaultPatientId ?? '');
  // When editing, start from the entry exactly as it was logged (its own unit, so nothing rounds).
  const [initial] = useState(() => (observation ? measurementInput(type, observation) : undefined));
  const [value, setValue] = useState<number | string>(initial?.value ?? '');
  const [unit, setUnit] = useState(() => initial?.unit ?? readPreferredUnit(type));
  const [when, setWhen] = useState<string | null>(() =>
    toPickerDateTime(initial ? new Date(initial.effective) : new Date()),
  );
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);

  const valueError = validateValue(type, typeof value === 'number' ? value : undefined, unit);
  const whoError = who ? undefined : 'Choose who this is for.';
  const whenDate = when ? parsePickerDateTime(when) : undefined;
  const whenError = whenDate ? undefined : 'Pick when it was measured.';
  const memberName = memberDisplayName(
    members?.find((m) => m.id === who) ?? {
      resourceType: 'Patient',
    },
  );

  async function save() {
    if (valueError || whoError || !whenDate || typeof value !== 'number') {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    try {
      const input = { value, unit, effective: whenDate.toISOString() };
      const saved = observation
        ? await medplum.updateResource(withMeasurement(type, observation, input))
        : await medplum.createResource(
            buildMeasurement(
              type,
              { reference: `Patient/${who}` },
              input,
              profileReference(profile),
            ),
          );
      if (!observation) {
        // Correcting an old entry (maybe logged in the other unit) doesn't change the preference.
        storePreferredUnit(type, unit);
        countUse('add.log');
      }
      notifications.show({
        color: 'shiso',
        message: observation
          ? `${type.label} entry updated.`
          : `${type.label} saved for ${memberName}.`,
      });
      onSaved?.(saved);
      onClose();
    } catch (err) {
      notifications.show({
        color: 'red',
        message:
          err instanceof Error ? err.message : `Could not save the ${type.label.toLowerCase()}.`,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack>
      {!patientId && (
        <MemberPicker value={who} onChange={setWho} error={showErrors ? whoError : undefined} />
      )}
      <Group align="flex-end" gap="sm" wrap="nowrap">
        <NumberInput
          label={type.label}
          withAsterisk
          data-autofocus
          inputMode="decimal"
          decimalScale={type.decimals}
          min={0}
          hideControls
          style={{ flex: 1 }}
          styles={{ input: { fontSize: 18, fontVariantNumeric: 'tabular-nums' } }}
          rightSection={unitOf(type, unit)?.label}
          rightSectionWidth={44}
          value={value}
          onChange={setValue}
          error={showErrors ? valueError : undefined}
        />
        {type.units.length > 1 && (
          <SegmentedControl
            aria-label="Unit"
            radius="xl"
            mb={showErrors && valueError ? 22 : 0}
            data={[...type.units].reverse().map((u) => ({ value: u.code, label: u.label }))}
            value={unit}
            onChange={setUnit}
          />
        )}
      </Group>
      <DateTimePicker
        label="When"
        withAsterisk
        valueFormat="MMM D, YYYY h:mm A"
        timePickerProps={{ format: '12h' }}
        maxDate={new Date()}
        value={when}
        onChange={setWhen}
        error={showErrors ? whenError : undefined}
      />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button loading={busy} onClick={() => void save()}>
          Save
        </Button>
      </Group>
    </Stack>
  );
}
