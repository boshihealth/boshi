import { BLOOD_TYPE_CODE } from '@boshi/fhir-model';
import type { MedplumClient } from '@medplum/core';
import type {
  AllergyIntolerance,
  Condition,
  DocumentReference,
  Encounter,
  Immunization,
  MedicationRequest,
  MedicationStatement,
  Observation,
  Patient,
  Procedure,
  VisionPrescription,
} from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useFreshKey } from '../../components/keep-fresh.ts';
import { recall, startKeeping } from '../../components/kept.ts';

/** A list that loaded, or the plain reason it did not. */
export type Loaded<T> = { ok: true; items: T[] } | { ok: false; error: string };

export interface MemberRecord {
  patient: Patient;
  documents: Loaded<DocumentReference>;
  medicines: Loaded<MedicationRequest | MedicationStatement>;
  vaccines: Loaded<Immunization>;
  allergies: Loaded<AllergyIntolerance>;
  conditions: Loaded<Condition>;
  vision: Loaded<VisionPrescription>;
  procedures: Loaded<Procedure>;
  /** Blood type Observations (LOINC 882-1); the newest is the member's blood type. */
  bloodTypes: Loaded<Observation>;
  /** Every Encounter; `visitsFrom` picks the ones that are visits. */
  visits: Loaded<Encounter>;
}

/** The most Medplum gives at once: a portal can bring in years of records. */
const COUNT = '1000';

async function list<T>(what: string, load: () => Promise<T[]>): Promise<Loaded<T>> {
  try {
    return { ok: true, items: await load() };
  } catch {
    return { ok: false, error: `Could not load ${what}. Try again in a moment.` };
  }
}

/** Loads one member and every part of their record in parallel. */
export async function loadMemberRecord(medplum: MedplumClient, id: string): Promise<MemberRecord> {
  const opts = { cache: 'no-cache' as const };
  const byPatient = { patient: `Patient/${id}`, _count: COUNT };
  const [
    patient,
    documents,
    requests,
    statements,
    vaccines,
    allergies,
    conditions,
    vision,
    procedures,
    bloodTypes,
    visits,
  ] = await Promise.all([
    medplum.readResource('Patient', id, opts),
    list('documents', () => medplum.searchResources('DocumentReference', byPatient, opts)),
    list('medicines', () => medplum.searchResources('MedicationRequest', byPatient, opts)),
    list('medicines', () => medplum.searchResources('MedicationStatement', byPatient, opts)),
    list('vaccines', () => medplum.searchResources('Immunization', byPatient, opts)),
    list('allergies', () => medplum.searchResources('AllergyIntolerance', byPatient, opts)),
    list('conditions', () => medplum.searchResources('Condition', byPatient, opts)),
    list('prescriptions', () => medplum.searchResources('VisionPrescription', byPatient, opts)),
    list('procedures', () => medplum.searchResources('Procedure', byPatient, opts)),
    list('blood type', () =>
      medplum.searchResources(
        'Observation',
        { ...byPatient, code: `${BLOOD_TYPE_CODE.system}|${BLOOD_TYPE_CODE.code}` },
        opts,
      ),
    ),
    // Newest first, in case there are more.
    list('visits', () =>
      medplum.searchResources('Encounter', { ...byPatient, _sort: '-date' }, opts),
    ),
  ]);
  const medicines: Loaded<MedicationRequest | MedicationStatement> =
    requests.ok && statements.ok
      ? { ok: true, items: [...requests.items, ...statements.items] }
      : { ok: false, error: 'Could not load medicines. Try again in a moment.' };
  return {
    patient,
    documents,
    medicines,
    vaccines,
    allergies,
    conditions,
    vision,
    procedures,
    bloodTypes,
    visits,
  };
}

const keptAs = (id: string) => `record ${id}`;

/** Whether every part of a record loaded. */
const isWhole = (record: MemberRecord) =>
  Object.values(record).every((part: object) => !('ok' in part) || part.ok);

/** The member's record; `reload` fetches it again, e.g. after adding something. */
export function useMemberRecord(id: string | undefined) {
  const medplum = useMedplum();
  const [record, setRecord] = useState<MemberRecord>();
  const [failed, setFailed] = useState<{ id: string; error: string }>();
  const [refreshKey, setRefreshKey] = useState(0);
  const freshKey = useFreshKey();

  useEffect(() => {
    if (!id) {
      return undefined;
    }
    let cancelled = false;
    const keep = startKeeping<MemberRecord>(medplum, keptAs(id));
    loadMemberRecord(medplum, id)
      .then((result) => {
        const whole = isWhole(result);
        if (whole) {
          keep(result);
        }
        if (!cancelled) {
          // Rather all of what was read before than half of it now.
          setRecord(whole ? result : (recall<MemberRecord>(medplum, keptAs(id)) ?? result));
          setFailed(undefined);
        }
      })
      .catch(() => {
        if (!cancelled && !recall(medplum, keptAs(id))) {
          setFailed({ id, error: 'We could not find this family member.' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, id, refreshKey, freshKey]);

  const kept = id ? recall<MemberRecord>(medplum, keptAs(id)) : undefined;
  return {
    record: record?.patient.id === id ? record : kept,
    error: failed?.id === id ? failed?.error : undefined,
    reload: () => {
      setRefreshKey((k) => k + 1);
    },
  };
}
