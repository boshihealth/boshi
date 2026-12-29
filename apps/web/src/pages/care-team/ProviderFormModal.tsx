import { parseSourceUri, ProviderSpecialties } from '@boshi/fhir-model';
import {
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Group,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { CareTeam, Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import {
  emptyProvider,
  practitionerIds,
  providerToInput,
  validateProvider,
  type Provider,
  type ProviderInput,
  type ProviderRecords,
} from '../../care-team/providers.ts';
import { saveProvider, setProviderMembers } from '../../care-team/save.ts';
import { memberDisplayName } from '../../household.ts';
import { countUse } from '../../settings/usage.ts';

const firstNameOf = (patient: Patient) =>
  patient.name?.[0]?.given?.[0] ?? memberDisplayName(patient);

interface ProviderFormModalProps {
  /** The member whose tab this is; chosen by default for a new provider. */
  member: Patient;
  /** Everyone in the household you can see. */
  members: Patient[];
  records: ProviderRecords;
  careTeams: CareTeam[];
  /** Set to edit a provider; leave out to add one. */
  provider?: Provider | undefined;
  /** The members who see this provider now (when editing). */
  seenBy?: string[] | undefined;
  onClose: () => void;
  onSaved: () => void;
}

/** Add or edit a doctor, dentist or therapist, and choose which members see them. */
export function ProviderFormModal({
  member,
  members,
  records,
  careTeams,
  provider,
  seenBy,
  onClose,
  onSaved,
}: ProviderFormModalProps) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const [input, setInput] = useState<ProviderInput>(() =>
    provider ? providerToInput(provider) : emptyProvider(),
  );
  const [chosen, setChosen] = useState<string[]>(() => seenBy ?? [member.id ?? '']);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  const error = validateProvider(input);
  const noneChosen = chosen.length === 0;
  const original =
    provider && !provider.manual
      ? parseSourceUri(provider.practitioner.meta?.source ?? '')?.plugin === 'file-import'
        ? 'imported file'
        : 'patient portal'
      : undefined;
  const set = (field: keyof ProviderInput) => (value: string) => {
    setInput((current) => ({ ...current, [field]: value }));
  };
  const clinics = [
    ...new Set(
      records.organizations
        .filter((o) => o.active !== false)
        .map((o) => o.name?.trim())
        .filter((n): n is string => Boolean(n)),
    ),
  ].sort();

  async function save() {
    if (error || noneChosen) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    try {
      const practitioner = await saveProvider(medplum, input, records, provider);
      await setProviderMembers(
        medplum,
        practitioner,
        chosen,
        members,
        careTeams,
        provider && practitionerIds(provider),
      );
    } catch {
      setSaving(false);
      setSaveError("We couldn't save this provider. Check your connection and try again.");
      return;
    }
    if (!provider) {
      countUse('add.care-provider');
    }
    notifications.show({ message: `Saved ${input.name.trim()}.` });
    onSaved();
  }

  return (
    <Modal
      opened
      onClose={onClose}
      title={provider ? 'Edit provider' : 'Add a provider'}
      fullScreen={phone}
    >
      <Stack>
        {original && (
          <Text size="sm" c="dimmed">
            This provider came from {original === 'imported file' ? 'an' : 'a'} {original}. What you
            change here is saved as your family's own details, and the original record isn't
            changed. Clear a field to go back to what the {original} says.
          </Text>
        )}
        <TextInput
          label="Name"
          placeholder="e.g. Dr. Elena Lin, MD"
          withAsterisk={!original}
          disabled={Boolean(original)}
          data-autofocus={original ? undefined : true}
          value={input.name}
          onChange={(e) => {
            set('name')(e.currentTarget.value);
          }}
          error={showErrors && error === "Enter the provider's name." ? error : undefined}
        />
        <Autocomplete
          label="Specialty (optional)"
          placeholder="e.g. Pediatrics, Dentist"
          data={ProviderSpecialties.map((s) => s.label)}
          value={input.specialty}
          onChange={set('specialty')}
        />
        <Autocomplete
          label="Clinic or practice (optional)"
          placeholder="e.g. Cedar Grove Clinic"
          data={clinics}
          value={input.clinic}
          onChange={set('clinic')}
        />
        <TextInput
          label="Address (optional)"
          placeholder="e.g. 420 Maple Ave, Suite 210, San Francisco, CA"
          value={input.address}
          onChange={(e) => {
            set('address')(e.currentTarget.value);
          }}
        />
        <TextInput
          label="Phone (optional)"
          type="tel"
          inputMode="tel"
          placeholder="e.g. (415) 555-0192"
          value={input.phone}
          onChange={(e) => {
            set('phone')(e.currentTarget.value);
          }}
          error={showErrors && error === 'Check the phone number.' ? error : undefined}
        />
        <Checkbox.Group
          label="Who sees this provider?"
          withAsterisk
          value={chosen}
          onChange={setChosen}
          error={showErrors && noneChosen ? 'Choose at least one person.' : undefined}
        >
          <Stack gap="xs" mt={6}>
            {members.map((m) => (
              <Checkbox key={m.id} value={m.id ?? ''} label={firstNameOf(m)} />
            ))}
          </Stack>
        </Checkbox.Group>
        <Text size="xs" c="dimmed">
          Everyone in your household can see this provider's name and contact details. Who they see
          is shared only with people who can see that family member.
        </Text>
        {saveError && <Alert color="red">{saveError}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
