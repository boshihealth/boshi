import { Alert, Anchor, Loader, SimpleGrid, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconAlertTriangle,
  IconFirstAidKit,
  IconEye,
  IconHeartbeat,
  IconPill,
  IconVaccine,
} from '@tabler/icons-react';
import type {
  AllergyIntolerance,
  Condition,
  Immunization,
  MedicationRequest,
  Observation,
  Procedure,
  Resource,
  VisionPrescription,
} from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { isHidden } from '@boshi/forms';
import { useState } from 'react';
import { PageHeader } from '../../components/PageHeader.tsx';
import { ageInYears, formatBirthDate, memberDisplayName } from '../../household.ts';
import {
  allergyItem,
  bloodTypeItem,
  conditionItem,
  currentBloodType,
  immunizationItem,
  isFamilyEntered,
  isMistake,
  medicationItem,
  procedureItem,
  sortForSummary,
  visionItem,
  type RecordItem,
} from '../../member/records.ts';
import { useCurrentMember } from '../../members/MemberRoute.tsx';
import { useMembers } from '../../members/MembersContext.tsx';
import { type Loaded, useMemberRecord } from '../member/useMemberRecord.ts';
import { VisionPrescriptionModal } from '../member/VisionPrescriptionModal.tsx';
import { hideEntry, removeEntry, unhideEntry } from './edit.ts';
import { EditMemberModal } from './EditMemberModal.tsx';
import { RecordDetails, type RecordActions } from './RecordDetails.tsx';
import {
  AllergyForm,
  BloodTypeForm,
  ConditionForm,
  MedicationForm,
  ProcedureForm,
  VaccineForm,
  type RecordFormProps,
} from './RecordForms.tsx';
import { SummarySection } from './SummarySection.tsx';

type FormName =
  'medication' | 'condition' | 'allergy' | 'procedure' | 'vaccine' | 'vision' | 'blood-type';

/** The form open now: a new entry, or an edit of a saved record. */
interface OpenForm {
  name: FormName;
  editing?: Resource;
}

/** The form that edits a record of this type (only MedicationRequest for medicines). */
const FORM_FOR: Partial<Record<Resource['resourceType'], FormName>> = {
  MedicationRequest: 'medication',
  Condition: 'condition',
  AllergyIntolerance: 'allergy',
  Procedure: 'procedure',
  Immunization: 'vaccine',
  VisionPrescription: 'vision',
  Observation: 'blood-type',
};

/** The record being edited, if it is of the given type. */
function editingAs<T extends Resource>(form: OpenForm, type: T['resourceType']): T | undefined {
  return form.editing?.resourceType === type ? (form.editing as T) : undefined;
}

/**
 * The items of a list that loaded, in summary order; mistakes (entered in error) left out and
 * hidden ones marked, so the section folds them away.
 */
function itemsOf<T extends Resource>(loaded: Loaded<T>, toItem: (r: T) => RecordItem) {
  return loaded.ok
    ? sortForSummary(
        loaded.items
          .filter((r) => !isMistake(r))
          .map((r) => (isHidden(r) ? { ...toItem(r), hidden: true } : toItem(r))),
      )
    : [];
}

const errorOf = (loaded: Loaded<unknown>) => (loaded.ok ? undefined : loaded.error);

/** One member's health summary: what's on file in each part of their record, and ways to add to it. */
export function SummaryPage() {
  const member = useCurrentMember();
  const medplum = useMedplum();
  const { record, error, reload } = useMemberRecord(member.id);
  const [form, setForm] = useState<OpenForm>();
  const [details, setDetails] = useState<RecordItem>();
  const [editingMember, setEditingMember] = useState(false);
  const { refresh: refreshMembers } = useMembers();

  const name = memberDisplayName(member);
  const firstName = member.name?.[0]?.given?.[0] ?? name;
  const age = ageInYears(member.birthDate);
  const bloodType = record?.bloodTypes.ok ? currentBloodType(record.bloodTypes.items) : undefined;

  const about = [
    name,
    age === undefined ? undefined : `${String(age)} ${age === 1 ? 'year' : 'years'} old`,
    member.birthDate ? `Born ${formatBirthDate(member.birthDate)}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  const header = (
    <PageHeader
      eyebrow="Medical record"
      title="Health summary"
      description={
        <>
          {about}
          {record && (
            <>
              {' · '}
              <Anchor
                component="button"
                type="button"
                size="sm"
                onClick={() => {
                  if (bloodType) {
                    setDetails(bloodTypeItem(bloodType.label, bloodType.observation));
                  } else {
                    setForm({ name: 'blood-type' });
                  }
                }}
              >
                {bloodType ? `Blood type ${bloodType.label}` : 'Add blood type'}
              </Anchor>
            </>
          )}
          {' · '}
          <Anchor
            component="button"
            type="button"
            size="sm"
            onClick={() => {
              setEditingMember(true);
            }}
          >
            Edit details
          </Anchor>
          {editingMember && (
            <EditMemberModal
              member={member}
              onClose={() => {
                setEditingMember(false);
              }}
              onSaved={() => {
                setEditingMember(false);
                refreshMembers();
              }}
            />
          )}
        </>
      }
    />
  );

  if (error) {
    return (
      <Stack>
        {header}
        <Alert color="red">{error}</Alert>
      </Stack>
    );
  }
  if (!record) {
    return (
      <Stack>
        {header}
        <Loader />
      </Stack>
    );
  }

  const open = (name: FormName) => () => {
    setForm({ name });
  };

  /** Edit and remove what the family entered; hide what a portal or a file sent. */
  const actionsFor = (item: RecordItem): RecordActions => {
    const resource = item.resource;
    if (!resource?.id) {
      return {};
    }
    const done = (message: string) => {
      notifications.show({ message });
      setDetails(undefined);
      reload();
    };
    if (isHidden(resource)) {
      return {
        onUnhide: async () => {
          await unhideEntry(medplum, resource);
          done(`${item.title} is back in the summary.`);
        },
      };
    }
    if (!isFamilyEntered(resource)) {
      return {
        onHide: async () => {
          await hideEntry(medplum, resource);
          done(`Hid ${item.title}.`);
        },
      };
    }
    const name = FORM_FOR[resource.resourceType];
    return {
      ...(name
        ? {
            onEdit: () => {
              setDetails(undefined);
              setForm({ name, editing: resource });
            },
          }
        : {}),
      onRemove: async () => {
        await removeEntry(medplum, resource);
        done(`Removed ${item.title}.`);
      },
    };
  };
  const formProps: RecordFormProps = {
    patient: record.patient,
    firstName,
    onClose: () => {
      setForm(undefined);
    },
    onSaved: () => {
      setForm(undefined);
      reload();
    },
  };

  return (
    <Stack gap="xl">
      {header}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
        <SummarySection
          title="Medications"
          icon={IconPill}
          addLabel="Add medication"
          onAdd={open('medication')}
          items={itemsOf(record.medicines, medicationItem)}
          error={errorOf(record.medicines)}
          empty={`No medications yet. Add the medicines, vitamins or supplements ${firstName} takes.`}
          onOpen={setDetails}
        />
        <SummarySection
          title="Conditions"
          icon={IconHeartbeat}
          addLabel="Add condition"
          onAdd={open('condition')}
          items={itemsOf(record.conditions, conditionItem)}
          error={errorOf(record.conditions)}
          empty="No conditions recorded."
          onOpen={setDetails}
        />
        <SummarySection
          title="Allergies"
          icon={IconAlertTriangle}
          addLabel="Add allergy"
          onAdd={open('allergy')}
          items={itemsOf(record.allergies, allergyItem)}
          error={errorOf(record.allergies)}
          empty="No allergies recorded."
          onOpen={setDetails}
        />
        <SummarySection
          title="Procedures"
          icon={IconFirstAidKit}
          addLabel="Add procedure"
          onAdd={open('procedure')}
          items={itemsOf(record.procedures, procedureItem)}
          error={errorOf(record.procedures)}
          empty="No surgeries or procedures recorded."
          onOpen={setDetails}
        />
        <SummarySection
          title="Immunizations"
          icon={IconVaccine}
          addLabel="Add vaccine"
          onAdd={open('vaccine')}
          items={itemsOf(record.vaccines, immunizationItem)}
          error={errorOf(record.vaccines)}
          empty="No vaccines yet. Copy them from a vaccination card."
          onOpen={setDetails}
        />
        <SummarySection
          title="Eye prescription"
          icon={IconEye}
          addLabel="Add prescription"
          onAdd={open('vision')}
          items={itemsOf(record.vision, visionItem)}
          error={errorOf(record.vision)}
          empty="No glasses or contact lens prescriptions yet."
          onOpen={setDetails}
        />
      </SimpleGrid>
      {!record.bloodTypes.ok && (
        <Text size="sm" c="dimmed">
          {record.bloodTypes.error}
        </Text>
      )}
      {details && (
        <RecordDetails
          key={details.id}
          item={details}
          firstName={firstName}
          {...actionsFor(details)}
          onClose={() => {
            setDetails(undefined);
          }}
        />
      )}
      {form?.name === 'medication' && (
        <MedicationForm
          {...formProps}
          editing={editingAs<MedicationRequest>(form, 'MedicationRequest')}
        />
      )}
      {form?.name === 'condition' && (
        <ConditionForm {...formProps} editing={editingAs<Condition>(form, 'Condition')} />
      )}
      {form?.name === 'allergy' && (
        <AllergyForm
          {...formProps}
          editing={editingAs<AllergyIntolerance>(form, 'AllergyIntolerance')}
        />
      )}
      {form?.name === 'procedure' && (
        <ProcedureForm {...formProps} editing={editingAs<Procedure>(form, 'Procedure')} />
      )}
      {form?.name === 'vaccine' && (
        <VaccineForm {...formProps} editing={editingAs<Immunization>(form, 'Immunization')} />
      )}
      {form?.name === 'blood-type' && (
        <BloodTypeForm {...formProps} editing={editingAs<Observation>(form, 'Observation')} />
      )}
      {form?.name === 'vision' && (
        <VisionPrescriptionModal
          patient={record.patient}
          firstName={firstName}
          editing={editingAs<VisionPrescription>(form, 'VisionPrescription')}
          onClose={formProps.onClose}
          onSaved={formProps.onSaved}
        />
      )}
    </Stack>
  );
}
