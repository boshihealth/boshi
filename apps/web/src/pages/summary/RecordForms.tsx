import {
  allergyFromResponse,
  allergyInput,
  bloodTypeFromResponse,
  bloodTypeInput,
  buildAllergyResponse,
  buildBloodTypeResponse,
  buildConditionResponse,
  buildMedicationResponse,
  buildProcedureResponse,
  buildVaccineResponse,
  conditionFromResponse,
  conditionInput,
  emptyAllergy,
  emptyBloodType,
  emptyCondition,
  emptyMedication,
  emptyProcedure,
  emptyVaccine,
  medicationFromResponse,
  medicationInput,
  procedureFromResponse,
  procedureInput,
  Severities,
  vaccineFromResponse,
  vaccineInput,
  validateAllergy,
  validateBloodType,
  validateCondition,
  validateMedication,
  validateProcedure,
  validateVaccine,
  type Author,
  type ConvertOptions,
  type ExistingRecords,
  type AllergyInput,
  type BloodTypeInput,
  type ConditionInput,
  type MedicationInput,
  type ProcedureInput,
  type VaccineInput,
} from '@boshi/forms';
import { BloodTypes, CommonVaccines } from '@boshi/fhir-model';
import {
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Group,
  Radio,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useMediaQuery } from '@mantine/hooks';
import { createReference } from '@medplum/core';
import type {
  AllergyIntolerance,
  Condition,
  Immunization,
  MedicationRequest,
  Observation,
  Patient,
  Procedure,
} from '@medplum/fhirtypes';
import { useState, type ReactNode } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { parseTypedDate } from '../../household.ts';
import { useFormSave } from './useFormSave.ts';

/** Every Summary form gets the member, their first name, and what to do when closed or saved. */
export interface RecordFormProps {
  patient: Patient;
  firstName: string;
  onClose: () => void;
  onSaved: () => void;
}

/** A form that adds a new record, or edits `editing` (opened prefilled from it). */
export type EditableFormProps<T> = RecordFormProps & { editing?: T | undefined };

export interface FormShellProps {
  title: string;
  intro?: string | undefined;
  busy: boolean;
  saveError: string | undefined;
  onSave: () => void;
  onClose: () => void;
  children: ReactNode;
}

/** A form in a dialog: full screen on phones, with Cancel and Save at the bottom. */
export function FormShell({
  title,
  intro,
  busy,
  saveError,
  onSave,
  onClose,
  children,
}: FormShellProps) {
  const phone = useMediaQuery('(max-width: 36em)');
  return (
    <Modal opened onClose={onClose} title={title} fullScreen={phone}>
      <Stack>
        {intro && (
          <Text size="sm" c="dimmed">
            {intro}
          </Text>
        )}
        {children}
        {saveError && <Alert color="red">{saveError}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button loading={busy} onClick={onSave}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface DateFieldProps {
  label: string;
  value: string;
  required?: boolean;
  /** Allow dates after today (e.g. the planned last day of a medicine). */
  future?: boolean;
  description?: string;
  error: string | undefined;
  onChange: (value: string) => void;
}

/** A date typed or picked, US style; never in the future unless allowed. */
export function DateField({
  label,
  value,
  required,
  future,
  description,
  error,
  onChange,
}: DateFieldProps) {
  return (
    <DateInput
      label={required ? label : `${label} (optional)`}
      description={description}
      withAsterisk={required}
      placeholder="MM/DD/YYYY"
      valueFormat="MM/DD/YYYY"
      dateParser={parseTypedDate}
      {...(future ? {} : { maxDate: new Date() })}
      clearable={!required}
      value={value || null}
      error={error}
      onChange={(d) => {
        onChange(d ?? '');
      }}
    />
  );
}

interface DateRangeProps {
  start: string;
  end: string;
  errors: { start?: string | undefined; end?: string | undefined };
  /** What an empty end date means, e.g. "Leave empty if still taking it." */
  endHint: string;
  futureEnd?: boolean;
  onChange: (change: { start?: string; end?: string }) => void;
}

/** "Start date" and, right under it, "End date": no end date means it's still going on. */
function DateRange({ start, end, errors, endHint, futureEnd, onChange }: DateRangeProps) {
  return (
    <>
      <DateField
        label="Start date"
        value={start}
        error={errors.start}
        onChange={(value) => {
          onChange({ start: value });
        }}
      />
      <DateField
        label="End date"
        description={endHint}
        future={futureEnd ?? false}
        value={end}
        error={errors.end}
        onChange={(value) => {
          onChange({ end: value });
        }}
      />
    </>
  );
}

/** The member a form's records are about. */
export const subjectOf = (patient: Patient) => createReference(patient);

/** The conversion's options: when, who, and (when editing) the records to update in place. */
export const convertOptions = (
  now: string,
  author: Author | undefined,
  existing: ExistingRecords | undefined,
): ConvertOptions => ({ now, ...(author ? { author } : {}), ...(existing ? { existing } : {}) });

/** "Add medication" or "Edit medication". */
export const titleFor = (what: string, editing: unknown) => `${editing ? 'Edit' : 'Add'} ${what}`;

export function MedicationForm({
  patient,
  firstName,
  editing,
  onClose,
  onSaved,
}: EditableFormProps<MedicationRequest>) {
  const [input, setInput] = useState<MedicationInput>(() =>
    editing ? medicationInput(editing) : emptyMedication(),
  );
  const errors = validateMedication(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing,
    build: (now, author, existing) =>
      medicationFromResponse(
        buildMedicationResponse(input, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      ),
    savedMessage: `Saved ${firstName}'s medication.`,
    failedMessage: "We couldn't save this medication.",
    onSaved,
  });
  const set = (change: Partial<MedicationInput>) => {
    setInput({ ...input, ...change });
  };
  return (
    <FormShell
      title={titleFor('medication', editing)}
      intro={
        editing
          ? undefined
          : 'Prescriptions, over-the-counter medicines, vitamins and supplements all count.'
      }
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <TextInput
        label="Medicine name"
        withAsterisk
        placeholder="e.g. Vitamin D3 2000 IU"
        value={input.name}
        error={shown.name}
        onChange={(e) => {
          set({ name: e.currentTarget.value });
        }}
      />
      <TextInput
        label="Dose and how to take it (optional)"
        placeholder="e.g. 1 tablet every morning"
        value={input.dose}
        error={shown.dose}
        onChange={(e) => {
          set({ dose: e.currentTarget.value });
        }}
      />
      <Checkbox
        label="Only taken when needed"
        checked={input.asNeeded}
        onChange={(e) => {
          set({ asNeeded: e.currentTarget.checked });
        }}
      />
      <TextInput
        label="What it's for (optional)"
        placeholder="e.g. Migraines"
        value={input.reason}
        error={shown.reason}
        onChange={(e) => {
          set({ reason: e.currentTarget.value });
        }}
      />
      <DateRange
        start={input.start}
        end={input.end}
        errors={shown}
        endHint="Leave empty if still taking it."
        futureEnd
        onChange={set}
      />
    </FormShell>
  );
}

export function VaccineForm({
  patient,
  firstName,
  editing,
  onClose,
  onSaved,
}: EditableFormProps<Immunization>) {
  const [input, setInput] = useState<VaccineInput>(() =>
    editing ? vaccineInput(editing) : emptyVaccine(),
  );
  const errors = validateVaccine(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing,
    build: (now, author, existing) =>
      vaccineFromResponse(
        buildVaccineResponse(input, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      ),
    savedMessage: `Saved ${firstName}'s vaccine.`,
    failedMessage: "We couldn't save this vaccine.",
    onSaved,
  });
  const set = (change: Partial<VaccineInput>) => {
    setInput({ ...input, ...change });
  };
  return (
    <FormShell
      title={titleFor('vaccine', editing)}
      intro={editing ? undefined : "Copy it from a vaccination card or a clinic's record."}
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <Autocomplete
        label="Vaccine"
        withAsterisk
        placeholder="Start typing, e.g. Flu"
        data={CommonVaccines.map((v) => v.label)}
        value={input.name}
        error={shown.name}
        onChange={(name) => {
          set({ name });
        }}
      />
      <DateField
        label="Date given"
        required
        value={input.date}
        error={shown.date}
        onChange={(date) => {
          set({ date });
        }}
      />
      <TextInput
        label="Where it was given (optional)"
        placeholder="e.g. Corner Pharmacy"
        value={input.where}
        error={shown.where}
        onChange={(e) => {
          set({ where: e.currentTarget.value });
        }}
      />
    </FormShell>
  );
}

export function AllergyForm({
  patient,
  firstName,
  editing,
  onClose,
  onSaved,
}: EditableFormProps<AllergyIntolerance>) {
  const [input, setInput] = useState<AllergyInput>(() =>
    editing ? allergyInput(editing) : emptyAllergy(),
  );
  const errors = validateAllergy(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing,
    build: (now, author, existing) =>
      allergyFromResponse(
        buildAllergyResponse(input, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      ),
    savedMessage: `Saved ${firstName}'s allergy.`,
    failedMessage: "We couldn't save this allergy.",
    onSaved,
  });
  const set = (change: Partial<AllergyInput>) => {
    setInput({ ...input, ...change });
  };
  return (
    <FormShell
      title={titleFor('allergy', editing)}
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <TextInput
        label="Allergic to"
        withAsterisk
        placeholder="e.g. Penicillin, peanuts, bee stings"
        value={input.substance}
        error={shown.substance}
        onChange={(e) => {
          set({ substance: e.currentTarget.value });
        }}
      />
      <TextInput
        label="What happens (optional)"
        placeholder="e.g. Hives, swelling"
        value={input.reaction}
        error={shown.reaction}
        onChange={(e) => {
          set({ reaction: e.currentTarget.value });
        }}
      />
      <Radio.Group
        label="How bad is the reaction? (optional)"
        value={input.severity || 'unknown'}
        onChange={(v) => {
          set({ severity: Severities.find((s) => s === v) ?? '' });
        }}
      >
        <Group gap="md" mt={4}>
          <Radio value="unknown" label="Not sure" />
          <Radio value="mild" label="Mild" />
          <Radio value="moderate" label="Moderate" />
          <Radio value="severe" label="Severe" />
        </Group>
      </Radio.Group>
      <DateRange
        start={input.start}
        end={input.end}
        errors={shown}
        endHint="Leave empty if still allergic."
        onChange={set}
      />
    </FormShell>
  );
}

export function ConditionForm({
  patient,
  firstName,
  editing,
  onClose,
  onSaved,
}: EditableFormProps<Condition>) {
  const [input, setInput] = useState<ConditionInput>(() =>
    editing ? conditionInput(editing) : emptyCondition(),
  );
  const errors = validateCondition(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing,
    build: (now, author, existing) =>
      conditionFromResponse(
        buildConditionResponse(input, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      ),
    savedMessage: `Saved ${firstName}'s condition.`,
    failedMessage: "We couldn't save this condition.",
    onSaved,
  });
  const set = (change: Partial<ConditionInput>) => {
    setInput({ ...input, ...change });
  };
  return (
    <FormShell
      title={titleFor('condition', editing)}
      intro={
        editing ? undefined : 'A diagnosis or ongoing health problem, like asthma or migraines.'
      }
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <TextInput
        label="Condition"
        withAsterisk
        placeholder="e.g. Asthma"
        value={input.name}
        error={shown.name}
        onChange={(e) => {
          set({ name: e.currentTarget.value });
        }}
      />
      <DateRange
        start={input.start}
        end={input.end}
        errors={shown}
        endHint="Leave empty if it's still going on."
        onChange={set}
      />
      <Textarea
        label="Notes (optional)"
        placeholder="e.g. Managed with an inhaler"
        autosize
        minRows={2}
        value={input.notes}
        error={shown.notes}
        onChange={(e) => {
          set({ notes: e.currentTarget.value });
        }}
      />
    </FormShell>
  );
}

export function ProcedureForm({
  patient,
  firstName,
  editing,
  onClose,
  onSaved,
}: EditableFormProps<Procedure>) {
  const [input, setInput] = useState<ProcedureInput>(() =>
    editing ? procedureInput(editing) : emptyProcedure(),
  );
  const errors = validateProcedure(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing,
    build: (now, author, existing) =>
      procedureFromResponse(
        buildProcedureResponse(input, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      ),
    savedMessage: `Saved ${firstName}'s procedure.`,
    failedMessage: "We couldn't save this procedure.",
    onSaved,
  });
  const set = (change: Partial<ProcedureInput>) => {
    setInput({ ...input, ...change });
  };
  return (
    <FormShell
      title={titleFor('procedure', editing)}
      intro={
        editing ? undefined : 'A surgery or procedure, like having tonsils or wisdom teeth out.'
      }
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <TextInput
        label="What was done"
        withAsterisk
        placeholder="e.g. Wisdom tooth removal"
        value={input.name}
        error={shown.name}
        onChange={(e) => {
          set({ name: e.currentTarget.value });
        }}
      />
      <DateField
        label="Date"
        required
        value={input.date}
        error={shown.date}
        onChange={(date) => {
          set({ date });
        }}
      />
      <TextInput
        label="Doctor or place (optional)"
        placeholder="e.g. Dr. Ito, Pacific Oral Surgery"
        value={input.performer}
        error={shown.performer}
        onChange={(e) => {
          set({ performer: e.currentTarget.value });
        }}
      />
      <Textarea
        label="Notes (optional)"
        autosize
        minRows={2}
        value={input.notes}
        error={shown.notes}
        onChange={(e) => {
          set({ notes: e.currentTarget.value });
        }}
      />
    </FormShell>
  );
}

/** Adds a blood type, or corrects the one on file (`editing`). */
export function BloodTypeForm({
  patient,
  firstName,
  editing,
  onClose,
  onSaved,
}: EditableFormProps<Observation>) {
  const [input, setInput] = useState<BloodTypeInput>(() =>
    editing ? bloodTypeInput(editing) : emptyBloodType(),
  );
  const errors = validateBloodType(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing,
    build: (now, author, existing) =>
      bloodTypeFromResponse(
        buildBloodTypeResponse(input, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      ),
    savedMessage: `Saved ${firstName}'s blood type.`,
    failedMessage: "We couldn't save the blood type.",
    onSaved,
  });
  return (
    <FormShell
      title={titleFor('blood type', editing)}
      intro={editing ? undefined : 'Find it on a lab report, a blood donor card or a birth record.'}
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <Radio.Group
        label="Blood type"
        withAsterisk
        value={input.type}
        error={shown.type}
        onChange={(v) => {
          const type = BloodTypes.find((t) => t.label === v)?.label;
          setInput({ ...input, type: type ?? '' });
        }}
      >
        <SimpleGrid cols={4} spacing="xs" mt="xs">
          {BloodTypes.map((t) => (
            <Radio.Card
              key={t.label}
              value={t.label}
              p="sm"
              radius="md"
              aria-label={t.label}
              bg={input.type === t.label ? 'plum.0' : undefined}
              style={
                input.type === t.label
                  ? { borderColor: 'var(--mantine-color-plum-7)', borderWidth: 2 }
                  : undefined
              }
            >
              <Text ta="center" fw={600} ff="monospace">
                {t.label}
              </Text>
            </Radio.Card>
          ))}
        </SimpleGrid>
      </Radio.Group>
      <DateField
        label="Date tested"
        value={input.date}
        error={shown.date}
        onChange={(date) => {
          setInput({ ...input, date });
        }}
      />
    </FormShell>
  );
}
