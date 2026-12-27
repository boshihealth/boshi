import {
  buildVisionPrescriptionResponse,
  emptyVisionPrescription,
  validateVisionPrescription,
  visionPrescriptionFromResponse,
  visionPrescriptionInput,
  type Eye,
  type EyeInput,
  type VisionPrescriptionInput,
} from '@boshi/forms';
import {
  Alert,
  Button,
  Fieldset,
  Group,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { createReference } from '@medplum/core';
import type { Patient, VisionPrescription } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { parseTypedDate } from '../../household.ts';
import { currentAuthor, loadExisting } from '../summary/edit.ts';
import { countUse } from '../../settings/usage.ts';

interface VisionPrescriptionModalProps {
  patient: Patient;
  firstName: string;
  onClose: () => void;
  onSaved: () => void;
  /** The prescription to edit (opened prefilled from it); a new one when absent. */
  editing?: VisionPrescription | undefined;
}

/**
 * The vision prescription form (ADR-008). It fills in the form's QuestionnaireResponse, turns it
 * into records with the same function a bot will use (@boshi/forms), and saves everything in one
 * transaction. Editing updates the prescription and its eye exam in place. Mount it only while
 * open, so each entry starts fresh.
 */
export function VisionPrescriptionModal({
  patient,
  firstName,
  onClose,
  onSaved,
  editing,
}: VisionPrescriptionModalProps) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const [input, setInput] = useState<VisionPrescriptionInput>(() =>
    editing ? visionPrescriptionInput(editing) : emptyVisionPrescription(),
  );
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const errors = validateVisionPrescription(input);
  const shown = showErrors ? errors : {};

  async function save() {
    if (Object.keys(errors).length > 0) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setSaveError(undefined);
    try {
      const now = new Date().toISOString();
      const author = currentAuthor(medplum);
      const existing = editing ? await loadExisting(medplum, editing) : undefined;
      const response = buildVisionPrescriptionResponse(
        input,
        createReference(patient),
        now,
        author,
      );
      await medplum.executeBatch(
        visionPrescriptionFromResponse(response, {
          now,
          ...(author ? { author } : {}),
          ...(existing ? { existing } : {}),
        }),
      );
      if (!editing) {
        countUse('add.summary-record');
      }
      notifications.show({ message: `Saved ${firstName}'s prescription.` });
      onSaved();
    } catch {
      setSaveError("We couldn't save this prescription. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const contacts = input.product === 'contact';

  return (
    <Modal
      opened
      onClose={onClose}
      title={editing ? 'Edit prescription' : 'Glasses or contacts prescription'}
      fullScreen={phone}
    >
      <Stack>
        <Text size="sm" c="dimmed">
          Copy the numbers from the prescription. Leave out anything that isn't on it.
        </Text>
        <SegmentedControl
          fullWidth
          value={input.product}
          onChange={(value) => {
            setInput({ ...input, product: value === 'contact' ? 'contact' : 'lens' });
          }}
          data={[
            { value: 'lens', label: 'Glasses' },
            { value: 'contact', label: 'Contact lenses' },
          ]}
        />
        <DateInput
          label="Date of the prescription"
          withAsterisk
          placeholder="MM/DD/YYYY"
          valueFormat="MM/DD/YYYY"
          dateParser={parseTypedDate}
          maxDate={new Date()}
          value={input.date || null}
          error={shown.date}
          onChange={(d) => {
            setInput({ ...input, date: d ?? '' });
          }}
        />
        <TextInput
          label="Eye doctor (optional)"
          placeholder="e.g. Dr. Lee, Bright Eyes Optometry"
          value={input.doctor}
          onChange={(e) => {
            setInput({ ...input, doctor: e.currentTarget.value });
          }}
        />
        {(['right', 'left'] as const).map((eye) => (
          <EyeFields
            key={eye}
            eye={eye}
            contacts={contacts}
            value={input[eye]}
            error={shown[eye]}
            onChange={(value) => {
              setInput({ ...input, [eye]: value });
            }}
          />
        ))}
        {shown.form && <Alert color="red">{shown.form}</Alert>}
        <Textarea
          label="Notes (optional)"
          placeholder="e.g. For reading and screens"
          autosize
          minRows={2}
          value={input.notes}
          onChange={(e) => {
            setInput({ ...input, notes: e.currentTarget.value });
          }}
        />
        {saveError && <Alert color="red">{saveError}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface EyeFieldsProps {
  eye: Eye;
  contacts: boolean;
  value: EyeInput;
  error: string | undefined;
  onChange: (value: EyeInput) => void;
}

function EyeFields({ eye, contacts, value, error, onChange }: EyeFieldsProps) {
  const field = (name: keyof EyeInput, label: string, placeholder: string, numeric = false) => (
    <TextInput
      label={label}
      placeholder={placeholder}
      value={value[name]}
      // Phone number pads have no minus sign, so only the axis (never negative) uses one.
      {...(numeric ? { inputMode: 'numeric' as const } : {})}
      autoComplete="off"
      onChange={(e) => {
        onChange({ ...value, [name]: e.currentTarget.value });
      }}
    />
  );
  return (
    <Fieldset legend={eye === 'right' ? 'Right eye (OD)' : 'Left eye (OS)'} p="sm">
      <SimpleGrid cols={{ base: 2, xs: 4 }} spacing="xs">
        {field('sphere', contacts ? 'Power (PWR)' : 'Sphere (SPH)', 'e.g. -1.25')}
        {field('cylinder', 'Cylinder (CYL)', 'e.g. -0.50')}
        {field('axis', 'Axis', 'e.g. 180', true)}
        {field('add', 'Add', 'e.g. +2.00')}
      </SimpleGrid>
      {error && (
        <Text size="sm" c="red" mt="xs">
          {error}
        </Text>
      )}
    </Fieldset>
  );
}
