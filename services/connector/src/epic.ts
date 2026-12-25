import { forEachReference, inTurns } from '@boshi/phr';
import type { Resource } from '@medplum/fhirtypes';
import type { ConnectorPlugin, FetchedRecords, SyncProblem } from './plugin.ts';
import { ReadError, SignInEndedError } from './portal-reader.ts';

/**
 * What to ask Epic for, always about one patient. Epic wants a category for some types, and keeps
 * each category behind its own permission, so they are asked for one by one.
 */
const SEARCHES: [type: string, params?: Record<string, string>][] = [
  ['AllergyIntolerance'],
  ['CarePlan', { category: '38717003' }], // SNOMED CT: longitudinal care plan
  ['CareTeam'],
  ['Condition', { category: 'problem-list-item' }],
  ['Condition', { category: 'encounter-diagnosis' }],
  ['Condition', { category: 'health-concern' }],
  ['Coverage'],
  ['Device'],
  ['DiagnosticReport'],
  ['DocumentReference'],
  ['Encounter'],
  ['Goal'],
  ['Immunization'],
  ['MedicationDispense'],
  ['MedicationRequest'],
  ['Observation', { category: 'laboratory' }],
  ['Observation', { category: 'vital-signs' }],
  ['Observation', { category: 'social-history' }],
  ['Procedure'],
  ['ServiceRequest'],
];

/** Read one by one, when a record points to them: Epic can't list these for a patient. */
const LINKED = [
  'Practitioner',
  'PractitionerRole',
  'Organization',
  'Location',
  'Medication',
  'Specimen',
];
const MAX_LINKED = 2000;

export const epic: ConnectorPlugin = {
  id: 'epic',
  creates: [...new Set([...SEARCHES.map(([type]) => type), ...LINKED])],

  async fetchRecords(portal, patientId): Promise<FetchedRecords> {
    const found = new Map<string, Resource>();
    const problems: SyncProblem[] = [];
    let signInEnded = false;
    const add = (records: Resource[]) => {
      for (const record of records) {
        // Without an id it couldn't be recognised next time, and would be added again.
        if (record.id) {
          found.set(`${record.resourceType}/${record.id}`, record);
        }
      }
    };
    /** Runs one request; a failure is noted and the rest carry on, unless the sign-in ended. */
    const attempt = async (request: () => Promise<void>, onError: (err: ReadError) => void) => {
      if (signInEnded) {
        return;
      }
      try {
        await request();
      } catch (err) {
        if (err instanceof SignInEndedError) {
          signInEnded = true;
        } else if (err instanceof ReadError) {
          onError(err);
        } else {
          throw err;
        }
      }
    };

    await inTurns(SEARCHES, ([type, params]) =>
      attempt(
        () => portal.search(type, { patient: patientId, ...params }, add),
        (err) => problems.push({ type, reason: err.temporary ? 'failed' : 'not-available' }),
      ),
    );

    // Doctors, clinics, medicines and samples; then what those point to (a role's clinic).
    const asked = new Set<string>();
    for (let round = 0; round < 3; round += 1) {
      const wanted = new Set<string>();
      for (const record of found.values()) {
        forEachReference(record, (ref) => {
          const local = portal.localReference(ref.reference);
          if (local && LINKED.includes(local.split('/')[0] ?? '') && !found.has(local)) {
            wanted.add(local);
          }
        });
      }
      const next = [...wanted].filter((r) => !asked.has(r)).slice(0, MAX_LINKED - asked.size);
      for (const reference of next) {
        asked.add(reference);
      }
      await inTurns(next, (reference) =>
        attempt(
          async () => {
            add([await portal.read(reference)]);
          },
          (err) => {
            // One that isn't allowed is no loss: the record still says the doctor's name.
            if (err.temporary) {
              problems.push({ type: reference.split('/')[0] ?? '', reason: 'failed' });
            }
          },
        ),
      );
    }
    return { records: [...found.values()], problems, signInEnded };
  },
};
