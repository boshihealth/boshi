import {
  buildDentalVisitResponse,
  buildMedicalVisitResponse,
  buildTherapyVisitResponse,
  DentalProcedures,
  dentalVisitFromResponse,
  dentalVisitInput,
  emptyDentalVisit,
  emptyMedicalVisit,
  emptyTherapyVisit,
  medicalVisitFromResponse,
  medicalVisitInput,
  therapyVisitFromResponse,
  therapyVisitInput,
  validateDentalVisit,
  validateMedicalVisit,
  validateTherapyVisit,
  visitKind,
  type DentalVisitInput,
  type MedicalVisitInput,
  type SavedVisit,
  type TherapyKind,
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
  SegmentedControl,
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
  everyProvider,
  familyCareTeam,
  isAmong,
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
  medical: '',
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
  const providers = data ? everyProvider(data.directory).sort(byName) : [];
  const onTeam = providers.filter((p) => isAmong(p, teamIds));
  const others = providers.filter((p) => !isAmong(p, teamIds));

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
    return !!data && !!name.trim() && (!found || !isAmong(found, teamIds));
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
      return { provider: input.provider, providerReference: input.providerReference };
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

/** The three kinds of visit the form offers; therapy covers psychiatrists too. */
export type VisitFormType = 'medical' | 'dental' | 'therapy';

const VISIT_TYPES: { value: VisitFormType; label: string }[] = [
  { value: 'medical', label: 'Medical' },
  { value: 'dental', label: 'Dental' },
  { value: 'therapy', label: 'Therapy' },
];

/** Words that change with the kind of visit. */
const WORDS: Record<VisitFormType, { name: string; provider: string; placeholder: string }> = {
  medical: {
    name: 'doctor visit',
    provider: 'Doctor or clinic',
    placeholder: 'e.g. Dr. Lin, Maple Pediatrics',
  },
  dental: {
    name: 'dental visit',
    provider: 'Dentist or clinic',
    placeholder: 'e.g. Dr. Sato, Bright Smiles Dental',
  },
  therapy: {
    name: 'therapy visit',
    provider: 'Therapist or clinic',
    placeholder: 'e.g. Dr. Ruiz, Harbor Counseling',
  },
};

/** Everything any kind of visit asks for, kept while switching kinds so nothing typed is lost. */
type AnyVisitInput = MedicalVisitInput & DentalVisitInput & { therapyKind: TherapyKind };

function emptyInput(): AnyVisitInput {
  return { ...emptyMedicalVisit(), ...emptyDentalVisit(), therapyKind: emptyTherapyVisit().kind };
}

interface VisitFormState {
  type: VisitFormType;
  input: AnyVisitInput;
}

/** The form's kind and answers for a saved visit. */
function stateOf(visit: SavedVisit): VisitFormState {
  const kind = visitKind(visit.encounter);
  if (kind === 'dental') {
    return { type: 'dental', input: { ...emptyInput(), ...dentalVisitInput(visit) } };
  }
  if (kind === 'therapy' || kind === 'psychiatry') {
    const { kind: therapyKind, ...rest } = therapyVisitInput(visit);
    return { type: 'therapy', input: { ...emptyInput(), ...rest, therapyKind } };
  }
  return { type: 'medical', input: { ...emptyInput(), ...medicalVisitInput(visit) } };
}

/**
 * One form for every visit: pick Medical, Dental or Therapy at the top, and the fields follow
 * (the reason for a doctor, what was done at the dentist, who was seen for therapy). Only the
 * date is required. Editing keeps the kind the visit was saved as.
 */
export function VisitForm({ patient, firstName, visit, onClose, onSaved }: VisitFormProps) {
  const [state, setState] = useState<VisitFormState>(() =>
    visit ? stateOf(visit) : { type: 'medical', input: emptyInput() },
  );
  const { type, input } = state;
  const words = WORDS[type];
  const kind: VisitKind = type === 'therapy' ? input.therapyKind : type;
  const provider = useVisitProvider(patient, firstName, kind);
  const therapyInput = { ...input, kind: input.therapyKind };
  const errors =
    type === 'dental'
      ? validateDentalVisit(input)
      : type === 'therapy'
        ? validateTherapyVisit(therapyInput)
        : validateMedicalVisit(input);
  const { shown, busy, saveError, save } = useFormSave({
    errors,
    editing: visit?.encounter,
    build: async (now, author, existing) => {
      const who = await provider.resolve(input);
      const subject = subjectOf(patient);
      const options = convertOptions(now, author, existing);
      if (type === 'dental') {
        return dentalVisitFromResponse(
          buildDentalVisitResponse({ ...input, ...who }, subject, now, author),
          options,
        );
      }
      if (type === 'therapy') {
        return therapyVisitFromResponse(
          buildTherapyVisitResponse({ ...therapyInput, ...who }, subject, now, author),
          options,
        );
      }
      return medicalVisitFromResponse(
        buildMedicalVisitResponse({ ...input, ...who }, subject, now, author),
        options,
      );
    },
    savedMessage: `Saved ${firstName}'s ${words.name}.`,
    failedMessage: "We couldn't save this visit.",
    onSaved,
  });
  const set = (change: Partial<AnyVisitInput>) => {
    setState({ type, input: { ...input, ...change } });
  };

  return (
    <FormShell
      title={visit ? `Edit ${words.name}` : 'Add visit'}
      intro={visit ? undefined : 'A doctor, dentist or therapy visit that already happened.'}
      busy={busy}
      saveError={saveError}
      onSave={save}
      onClose={onClose}
    >
      {!visit && (
        <Input.Wrapper label="Kind of visit">
          <SegmentedControl
            fullWidth
            mt={4}
            value={type}
            data={VISIT_TYPES}
            onChange={(value) => {
              const next = VISIT_TYPES.find((t) => t.value === value);
              if (next) {
                setState({ type: next.value, input });
              }
            }}
          />
        </Input.Wrapper>
      )}
      <DateField
        label="Date of the visit"
        required
        value={input.date}
        error={shown.date}
        onChange={(date) => {
          set({ date });
        }}
      />
      {type === 'therapy' && (
        <Radio.Group
          label="Who did they see?"
          value={input.therapyKind}
          onChange={(value) => {
            set({ therapyKind: value === 'psychiatry' ? 'psychiatry' : 'therapy' });
          }}
        >
          <Group gap="md" mt={4}>
            <Radio value="therapy" label="Therapist or counselor" />
            <Radio value="psychiatry" label="Psychiatrist" />
          </Group>
        </Radio.Group>
      )}
      <ProviderField
        label={words.provider}
        placeholder={words.placeholder}
        firstName={firstName}
        value={input.provider}
        error={shown.provider}
        provider={provider}
        onChange={set}
      />
      {type === 'medical' && (
        <TextInput
          label="Reason for the visit (optional)"
          placeholder="e.g. Yearly checkup, ear infection"
          value={input.reason}
          error={shown.reason}
          onChange={(e) => {
            set({ reason: e.currentTarget.value });
          }}
        />
      )}
      {type === 'dental' && (
        <>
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
        </>
      )}
      <Textarea
        label="Notes (optional)"
        description={
          type === 'therapy'
            ? 'Private: shown only when you open this visit, never in the list.'
            : undefined
        }
        placeholder={NOTE_PLACEHOLDERS[type]}
        autosize
        minRows={type === 'therapy' ? 3 : 2}
        value={input.notes}
        error={shown.notes}
        onChange={(e) => {
          set({ notes: e.currentTarget.value });
        }}
      />
    </FormShell>
  );
}

const NOTE_PLACEHOLDERS: Record<VisitFormType, string | undefined> = {
  medical: 'e.g. Antibiotics for 10 days. Follow up if no better.',
  dental: 'e.g. No cavities. Next cleaning in 6 months.',
  therapy: undefined,
};
