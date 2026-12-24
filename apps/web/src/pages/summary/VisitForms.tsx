import {
  buildDentalVisitResponse,
  buildTherapyVisitResponse,
  DentalProcedures,
  dentalVisitFromResponse,
  dentalVisitInput,
  emptyDentalVisit,
  emptyTherapyVisit,
  therapyVisitFromResponse,
  therapyVisitInput,
  validateDentalVisit,
  validateTherapyVisit,
  type DentalVisitInput,
  type SavedVisit,
  type TherapyVisitInput,
  type VisitProviderInput,
} from '@boshi/forms';
import type { VisitKind } from '@boshi/fhir-model';
import {
  Autocomplete,
  Checkbox,
  Chip,
  Group,
  Input,
  Radio,
  Textarea,
  TextInput,
} from '@mantine/core';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useRef, useState } from 'react';
import {
  byName,
  careTeamPractitionerIds,
  emptyProvider,
  familyCareTeam,
  type Provider,
} from '../../care-team/providers.ts';
import {
  addToCareTeam,
  loadCareTeams,
  saveProvider,
  type CareTeamData,
} from '../../care-team/save.ts';
import {
  convertOptions,
  DateField,
  FormShell,
  subjectOf,
  type RecordFormProps,
} from './RecordForms.tsx';
import { useFormSave } from './useFormSave.ts';

/** A visit form adds a new visit, or edits `visit` (opened prefilled from it). */
export type VisitFormProps = RecordFormProps & { visit?: SavedVisit | undefined };

/** The specialty a provider added from a visit form gets, so the Care team tab reads right. */
const SPECIALTY_FOR: Record<VisitKind, string> = {
  dental: 'Dentist',
  therapy: '',
  psychiatry: 'Psychiatry',
};

/**
 * Who the visit was with: one of the member's care team (or another household provider) picked
 * from a list, or a name typed. A typed name can be added to the member's care team on save, with
 * the Care team tab's own code, so the provider is stored once and the visit points to them.
 */
function useVisitProvider(patient: Patient, firstName: string, kind: VisitKind) {
  const medplum = useMedplum();
  const [data, setData] = useState<CareTeamData>();
  const [addToTeam, setAddToTeam] = useState(false);
  // A provider already added by an earlier try, so trying again never adds them twice.
  const added = useRef<{ name: string; reference: string }>(undefined);

  useEffect(() => {
    let cancelled = false;
    loadCareTeams(medplum)
      .then((loaded) => {
        if (!cancelled) {
          setData(loaded);
        }
      })
      .catch(() => {
        // Without the list, the name can still be typed.
      });
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  const patientId = patient.id ?? '';
  const team = data ? familyCareTeam(data.careTeams, patientId) : undefined;
  const teamIds = data ? careTeamPractitionerIds(team, data.records.roles) : [];
  const providers = data ? [...data.directory.values()].sort(byName) : [];
  const onTeam = providers.filter((p) => teamIds.includes(p.id));
  const others = providers.filter((p) => !teamIds.includes(p.id));

  /** The household provider with this name, preferring one on the member's care team. */
  const match = (name: string): Provider | undefined => {
    const typed = name.trim().toLowerCase();
    const same = (p: Provider) => p.name.toLowerCase() === typed;
    return typed ? (onTeam.find(same) ?? others.find(same)) : undefined;
  };

  /** The name as typed, pointing to the matching provider record if there is one. */
  const choose = (name: string): VisitProviderInput => {
    const found = match(name);
    return { provider: name, providerReference: found ? `Practitioner/${found.id}` : '' };
  };

  /** Whether to offer adding the typed name to the member's care team. */
  const canAdd = (name: string) => {
    const found = match(name);
    return !!data && !!name.trim() && (!found || !teamIds.includes(found.id));
  };

  const unique = (list: Provider[]) => [...new Set(list.map((p) => p.name))];
  const teamNames = unique(onTeam);
  const otherNames = unique(others).filter((n) => !teamNames.includes(n));

  /**
   * Before saving: if asked, puts the provider on the member's care team (adding them to the
   * household first when new), and returns the provider answers pointing to their record.
   */
  async function resolve(input: VisitProviderInput): Promise<VisitProviderInput> {
    const name = input.provider.trim();
    if (!addToTeam || !data || !canAdd(name)) {
      return input;
    }
    if (added.current?.name === name) {
      return { provider: name, providerReference: added.current.reference };
    }
    const practitioner =
      match(name)?.practitioner ??
      (await saveProvider(
        medplum,
        { ...emptyProvider(), name, specialty: SPECIALTY_FOR[kind] },
        data.records,
      ));
    await addToCareTeam(medplum, patient, practitioner, team);
    const reference = `Practitioner/${practitioner.id ?? ''}`;
    added.current = { name, reference };
    return { provider: name, providerReference: reference };
  }

  return {
    data: [
      ...(teamNames.length > 0 ? [{ group: `${firstName}'s care team`, items: teamNames }] : []),
      ...(otherNames.length > 0 ? [{ group: 'Others in your household', items: otherNames }] : []),
    ],
    choose,
    canAdd,
    addToTeam,
    setAddToTeam,
    resolve,
  };
}

interface ProviderFieldProps {
  label: string;
  placeholder: string;
  firstName: string;
  value: string;
  error: string | undefined;
  provider: ReturnType<typeof useVisitProvider>;
  onChange: (value: VisitProviderInput) => void;
}

function ProviderField({
  label,
  placeholder,
  firstName,
  value,
  error,
  provider,
  onChange,
}: ProviderFieldProps) {
  return (
    <>
      <Autocomplete
        label={`${label} (optional)`}
        placeholder={placeholder}
        data={provider.data}
        value={value}
        error={error}
        onChange={(name) => {
          onChange(provider.choose(name));
        }}
      />
      {provider.canAdd(value) && (
        <Checkbox
          label={`Add ${value.trim()} to ${firstName}'s care team`}
          checked={provider.addToTeam}
          onChange={(e) => {
            provider.setAddToTeam(e.currentTarget.checked);
          }}
        />
      )}
    </>
  );
}

export function DentalVisitForm({ patient, firstName, visit, onClose, onSaved }: VisitFormProps) {
  const [input, setInput] = useState<DentalVisitInput>(() =>
    visit ? dentalVisitInput(visit) : emptyDentalVisit(),
  );
  const provider = useVisitProvider(patient, firstName, 'dental');
  const errors = validateDentalVisit(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing: visit?.encounter,
    build: async (now, author, existing) => {
      const withProvider = { ...input, ...(await provider.resolve(input)) };
      return dentalVisitFromResponse(
        buildDentalVisitResponse(withProvider, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      );
    },
    savedMessage: `Saved ${firstName}'s dental visit.`,
    failedMessage: "We couldn't save this visit.",
    onSaved,
  });
  const set = (change: Partial<DentalVisitInput>) => {
    setInput({ ...input, ...change });
  };
  return (
    <FormShell
      title={visit ? 'Edit dental visit' : 'Log dental visit'}
      intro={visit ? undefined : 'A checkup, cleaning or anything else at the dentist.'}
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <DateField
        label="Date of the visit"
        required
        value={input.date}
        error={shown.date}
        onChange={(date) => {
          set({ date });
        }}
      />
      <ProviderField
        label="Dentist or clinic"
        placeholder="e.g. Dr. Sato, Bright Smiles Dental"
        firstName={firstName}
        value={input.provider}
        error={shown.provider}
        provider={provider}
        onChange={set}
      />
      <Input.Wrapper label="What was done (optional)">
        <Chip.Group
          multiple
          value={input.done}
          onChange={(done) => {
            set({ done });
          }}
        >
          <Group gap="xs" mt={6}>
            {DentalProcedures.map((p) => (
              <Chip key={p} value={p} radius="xl" variant="outline">
                {p}
              </Chip>
            ))}
          </Group>
        </Chip.Group>
      </Input.Wrapper>
      <TextInput
        label="Anything else done (optional)"
        placeholder="e.g. Crown, night guard"
        value={input.other}
        error={shown.other}
        onChange={(e) => {
          set({ other: e.currentTarget.value });
        }}
      />
      <Textarea
        label="Notes (optional)"
        placeholder="e.g. No cavities. Next cleaning in 6 months."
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

export function TherapyVisitForm({ patient, firstName, visit, onClose, onSaved }: VisitFormProps) {
  const [input, setInput] = useState<TherapyVisitInput>(() =>
    visit ? therapyVisitInput(visit) : emptyTherapyVisit(),
  );
  const provider = useVisitProvider(patient, firstName, input.kind);
  const errors = validateTherapyVisit(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing: visit?.encounter,
    build: async (now, author, existing) => {
      const withProvider = { ...input, ...(await provider.resolve(input)) };
      return therapyVisitFromResponse(
        buildTherapyVisitResponse(withProvider, subjectOf(patient), now, author),
        convertOptions(now, author, existing),
      );
    },
    savedMessage: `Saved ${firstName}'s therapy visit.`,
    failedMessage: "We couldn't save this visit.",
    onSaved,
  });
  const set = (change: Partial<TherapyVisitInput>) => {
    setInput({ ...input, ...change });
  };
  return (
    <FormShell
      title={visit ? 'Edit therapy visit' : 'Log therapy visit'}
      intro={visit ? undefined : 'A therapy, counseling or psychiatry appointment.'}
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      <DateField
        label="Date of the visit"
        required
        value={input.date}
        error={shown.date}
        onChange={(date) => {
          set({ date });
        }}
      />
      <Radio.Group
        label="Kind of visit"
        value={input.kind}
        onChange={(kind) => {
          set({ kind: kind === 'psychiatry' ? 'psychiatry' : 'therapy' });
        }}
      >
        <Group gap="md" mt={4}>
          <Radio value="therapy" label="Therapy or counseling" />
          <Radio value="psychiatry" label="Psychiatrist" />
        </Group>
      </Radio.Group>
      <ProviderField
        label="Therapist or clinic"
        placeholder="e.g. Dr. Ruiz, Harbor Counseling"
        firstName={firstName}
        value={input.provider}
        error={shown.provider}
        provider={provider}
        onChange={set}
      />
      <Textarea
        label="Notes (optional)"
        description="Private: shown only when you open this visit, never in the list."
        autosize
        minRows={3}
        value={input.notes}
        error={shown.notes}
        onChange={(e) => {
          set({ notes: e.currentTarget.value });
        }}
      />
    </FormShell>
  );
}
