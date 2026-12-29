import { NPI_SYSTEM, sourceUri } from '@boshi/fhir-model';
import type { HumanName, Practitioner, PractitionerRole } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  everyProvider,
  familyInput,
  practitionerIds,
  providerDirectory,
  providersFromRecords,
  providerToInput,
} from './providers.ts';

const EPIC = sourceUri('epic', 'https://epic.test/R4');
const OTHER = sourceUri('epic', 'https://other.test/R4');
const FAMILY = sourceUri('manual');

interface Person {
  name?: string | HumanName;
  source?: string;
  npi?: string;
  specialty?: string;
  clinic?: string;
  phone?: string;
  address?: string;
}

/** The household's providers for people with ids a, b, c, … */
function directoryOf(...people: Person[]) {
  const id = (i: number) => 'abcdef'.charAt(i);
  const practitioners = people.map(
    ({ name = 'Elena Lin, MD', source = EPIC, npi, address }, i): Practitioner => ({
      resourceType: 'Practitioner',
      id: id(i),
      meta: { source },
      name: [typeof name === 'string' ? { text: name } : name],
      ...(npi ? { identifier: [{ system: NPI_SYSTEM, value: npi }] } : {}),
      ...(address ? { address: [{ text: address }] } : {}),
    }),
  );
  const roles = people.map(({ source = EPIC, specialty, clinic, phone }, i): PractitionerRole => ({
    resourceType: 'PractitionerRole',
    id: `role-${id(i)}`,
    meta: { source },
    practitioner: { reference: `Practitioner/${id(i)}` },
    ...(specialty ? { specialty: [{ text: specialty }] } : {}),
    ...(clinic ? { organization: { display: clinic } } : {}),
    ...(phone ? { telecom: [{ system: 'phone', value: phone }] } : {}),
  }));
  return providerDirectory({ practitioners, roles, organizations: [], locations: [] });
}

const count = (...people: Person[]) => everyProvider(directoryOf(...people)).length;

describe('one person with several records', () => {
  it('is one provider, found under each id, with what all records say', () => {
    const directory = directoryOf({ name: 'Lin' }, {}, { specialty: 'Pediatrics', phone: '5' });
    expect(everyProvider(directory)).toHaveLength(2);
    const lin = directory.get('b');
    expect(lin).toBe(directory.get('c'));
    expect(lin && practitionerIds(lin).sort()).toEqual(['b', 'c']);
    expect(lin).toMatchObject({ specialty: 'Pediatrics', phone: '5' });
    // Suggested once, and not at all when another of their records is on the care team.
    const refs = ['b', 'c'].map((id) => ({ reference: `Practitioner/${id}` }));
    expect(providersFromRecords(refs, directory, [])).toEqual([lin]);
    expect(providersFromRecords(refs, directory, ['c'])).toEqual([]);
  });

  it('goes by the national number when both have one', () => {
    expect(count({ npi: '1', name: 'Elena Lin' }, { npi: '1', name: 'Elena Lin-Park' })).toBe(1);
    expect(count({ npi: '1' }, { npi: '2' })).toBe(2);
    // The third could be either.
    expect(count({ npi: '1' }, { npi: '2' }, {})).toBe(3);
  });

  it.each<[string, string, number]>([
    ['Dr. Elena Lin', 'ELENA LIN, MD', 1],
    ['Elena M. Lin, MD', 'Elena Maria Lin, M.D.', 1],
    ['Elena M. Lin', 'Elena K. Lin', 2],
    ['Elena Lin, MD', 'Elena Lin, RN', 2],
    ['Sam Lin, Jr.', 'Sam Lin', 2],
    ['Dr. Lin', 'Dr. Lin', 2],
    ['E. Lin', 'E. Lin', 2],
    ['Elena Lin', 'Erin Lin', 2],
  ])('%s and %s', (one, other, expected) => {
    expect(count({ name: one }, { name: other })).toBe(expected);
  });

  it('keeps one name apart when the specialty differs', () => {
    expect(count({ specialty: 'Pediatrics' }, { specialty: 'Cardiology' })).toBe(2);
    const phone = '(415) 555-0192';
    expect(
      count({ specialty: 'Pediatrics', phone }, { specialty: 'Child health', phone: '4155550192' }),
    ).toBe(1);
  });

  it('needs more than a name between two sources', () => {
    expect(count({}, { source: OTHER })).toBe(2);
    expect(count({ clinic: 'Cedar Clinic' }, { source: OTHER, clinic: 'cedar clinic' })).toBe(1);
  });

  it('leaves two the family typed in, and shows theirs over a portal’s', () => {
    const typed = { source: FAMILY, specialty: 'Pediatrics' };
    expect(count(typed, typed)).toBe(2);
    const [entry, ...rest] = everyProvider(directoryOf({ specialty: 'Pediatrics' }, typed));
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ id: 'b', manual: true, otherIds: ['a'] });
  });

  it('never puts one clinic’s address with another’s name', () => {
    const [entry] = everyProvider(
      directoryOf(
        { clinic: 'Cedar Clinic', specialty: 'Pediatrics', phone: '4155550192' },
        { clinic: 'Hill Clinic', address: '1 Hill Road' },
      ),
    );
    expect(entry?.clinic).toBe('Cedar Clinic');
    expect(entry?.address).toBeUndefined();
  });

  it('doesn’t take another record’s details for the family’s own when saved', () => {
    const [entry] = everyProvider(
      directoryOf({ clinic: 'Cedar Clinic' }, { specialty: 'Pediatrics' }),
    );
    expect(entry && familyInput(providerToInput(entry), entry)).toMatchObject({
      specialty: '',
      clinic: '',
    });
  });
});
