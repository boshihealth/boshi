import { Alert, Anchor, Loader, SimpleGrid, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconAlertTriangle,
  IconFirstAidKit,
  IconEye,
  IconHeartbeat,
  IconPill,
  IconStethoscope,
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
import { isHidden, isKeptSeparate, visitKind, type SavedVisit } from '@boshi/forms';
import { useState } from 'react';
import { PageHeader } from '../../components/PageHeader.tsx';
import { ageInYears, formatBirthDate, memberDisplayName } from '../../household.ts';
import { conditionItems, notedAt } from '../../member/conditions.ts';
import {
  allergyItem,
  bloodTypeItem,
  currentBloodType,
  immunizationItem,
  isFamilyEntered,
  isMistake,
  isVisitProcedure,
  medicationItem,
  procedureItem,
  sortForSummary,
  visionItem,
  visitItem,
  visitsFrom,
  type RecordItem,
} from '../../member/records.ts';
import { recordsOf, withoutCopies } from '../../member/same-record.ts';
import { useCurrentMember } from '../../members/MemberRoute.tsx';
import { useMembers } from '../../members/MembersContext.tsx';
import { type Loaded, useMemberRecord } from '../member/useMemberRecord.ts';
import { VisionPrescriptionModal } from '../member/VisionPrescriptionModal.tsx';
import { hideEntry, removeEntry, setSeparate, unhideEntry } from './edit.ts';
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
import { VisitForm } from './VisitForms.tsx';

type FormName =
  | 'medication'
  | 'condition'
  | 'allergy'
  | 'procedure'
  | 'vaccine'
  | 'vision'
  | 'blood-type'
  | 'visit';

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

/** The form that edits a record: by its type, and for a visit (an Encounter) by its kind. */
function formFor(resource: Resource): FormName | undefined {
  if (resource.resourceType === 'Encounter') {
    const kind = visitKind(resource);
    return kind ? 'visit' : undefined;
  }
  return FORM_FOR[resource.resourceType];
}

/** The record being edited, if it is of the given type. */
function editingAs<T extends Resource>(form: OpenForm, type: T['resourceType']): T | undefined {
  return form.editing?.resourceType === type ? (form.editing as T) : undefined;
}

/** Items in summary order, with what several sources report as one entry. */
const listed = (items: RecordItem[]) => sortForSummary(withoutCopies(items));

/**
 * The items of a list that loaded, in summary order; mistakes (entered in error) left out and
 * hidden ones marked, so the section folds them away.
 */
function itemsOf<T extends Resource>(
  loaded: Loaded<T>,
  toItem: (r: T) => RecordItem,
  keep: (r: T) => boolean = () => true,
) {
  return loaded.ok
    ? listed(
        loaded.items
          .filter((r) => !isMistake(r) && keep(r))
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
  /** One source's copy of the entry in `details`, open on top of it. */
  const [copy, setCopy] = useState<RecordItem>();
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

  const conditions = record.conditions.ok ? record.conditions.items : [];
  // Visits, with what was done at each and their notes (both listed with the visit only).
  const visits: SavedVisit[] = record.visits.ok
    ? visitsFrom(
        record.visits.items,
        record.procedures.ok ? record.procedures.items : [],
        record.documents.ok ? record.documents.items : [],
      )
    : [];
  const visitOf = (form: OpenForm) =>
    visits.find((v) => form.editing && v.encounter.id === form.editing.id);

  const closeDetails = () => {
    setCopy(undefined);
    setDetails(undefined);
  };
  const done = (message: string) => {
    notifications.show({ message });
    closeDetails();
    reload();
  };
  /** Edit and remove what the family entered; hide what a portal or a file sent. */
  const changesFor = (item: RecordItem, resource: Resource): RecordActions => {
    // An entry with copies is hidden only when all of them are.
    if (item.hidden ?? isHidden(resource)) {
      return {
        onUnhide: async () => {
          await unhideEntry(medplum, recordsOf(item));
          done(`${item.title} is back in the summary.`);
        },
      };
    }
    if (!isFamilyEntered(resource)) {
      return {
        onHide: async () => {
          await hideEntry(medplum, recordsOf(item));
          done(`Hid ${item.title}.`);
        },
      };
    }
    const name = formFor(resource);
    return {
      ...(name
        ? {
            onEdit: () => {
              closeDetails();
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
  const actionsFor = (item: RecordItem): RecordActions => {
    const { resource } = item;
    if (!resource?.id) {
      return {};
    }
    return {
      ...changesFor(item, resource),
      onOpenCopy: setCopy,
      onSeparate: async (other) => {
        if (other.resource) {
          await setSeparate(medplum, other.resource, true);
          done('These are now listed separately.');
        }
      },
      ...(isKeptSeparate(resource)
        ? {
            onRejoin: async () => {
              await setSeparate(medplum, resource, false);
              done(`${item.title} can be matched with other sources again.`);
            },
          }
        : {}),
    };
  };
  /** One source's copy: hiding is for the whole entry, so only the family's own can change here. */
  const copyActionsFor = ({ resource, ...item }: RecordItem): RecordActions =>
    resource?.id && isFamilyEntered(resource) && !item.hidden
      ? changesFor({ ...item, resource }, resource)
      : {};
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
          items={listed(conditionItems(conditions, visits))}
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
          items={itemsOf(record.procedures, procedureItem, (p) => !isVisitProcedure(p, visits))}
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
        <SummarySection
          title="Visits"
          icon={IconStethoscope}
          addLabel="Add visit"
          onAdd={open('visit')}
          items={listed(
            visits.map((v) => ({
              ...visitItem(v, notedAt(v, conditions)),
              ...(isHidden(v.encounter) ? { hidden: true } : {}),
            })),
          )}
          error={errorOf(record.visits)}
          empty={`No visits yet. Add ${firstName}'s doctor, dentist and therapy visits.`}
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
      {details && copy && (
        <RecordDetails
          key={`copy-${copy.id}`}
          item={copy}
          firstName={firstName}
          {...copyActionsFor(copy)}
          onClose={() => {
            setCopy(undefined);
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
      {form?.name === 'visit' && <VisitForm {...formProps} visit={visitOf(form)} />}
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
