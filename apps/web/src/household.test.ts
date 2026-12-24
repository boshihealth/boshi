import { describe, expect, it } from 'vitest';
import {
  ageInYears,
  applyMemberInput,
  buildMemberPatient,
  formatBirthDate,
  memberDisplayName,
  memberInputOf,
  parseTypedDate,
  validateHouseholdName,
  validateMember,
} from './household.ts';

const today = new Date('2026-12-23T12:00:00');

describe('validateHouseholdName', () => {
  it('needs 4 to 72 characters, as Medplum requires', () => {
    expect(validateHouseholdName('Shen')).toBeUndefined();
    expect(validateHouseholdName(' Ab ')).toBeDefined();
    expect(validateHouseholdName('x'.repeat(73))).toBeDefined();
  });
});

describe('validateMember', () => {
  it('needs a first name', () => {
    expect(
      validateMember({ firstName: ' ', lastName: 'Shen', birthDate: '' }, today),
    ).toBeDefined();
  });

  it('accepts a missing birth date', () => {
    expect(
      validateMember({ firstName: 'Mei', lastName: '', birthDate: '' }, today),
    ).toBeUndefined();
  });

  it('rejects malformed and future birth dates', () => {
    expect(
      validateMember({ firstName: 'Mei', lastName: '', birthDate: '30/04/2018' }, today),
    ).toBeDefined();
    expect(
      validateMember({ firstName: 'Mei', lastName: '', birthDate: '2030-01-01' }, today),
    ).toBeDefined();
  });
});

describe('buildMemberPatient', () => {
  it('builds a Patient marked as entered by hand', () => {
    expect(
      buildMemberPatient({ firstName: ' Mei ', lastName: 'Shen', birthDate: '2018-04-30' }),
    ).toEqual({
      resourceType: 'Patient',
      meta: { source: 'https://boshihealth.com/fhir/source/manual' },
      active: true,
      name: [{ use: 'official', given: ['Mei'], family: 'Shen' }],
      birthDate: '2018-04-30',
    });
  });

  it('leaves out empty last name and birth date', () => {
    const patient = buildMemberPatient({ firstName: 'Mei', lastName: '', birthDate: '' });
    expect(patient.name?.[0]).not.toHaveProperty('family');
    expect(patient).not.toHaveProperty('birthDate');
  });
});

describe('memberDisplayName', () => {
  it('joins given and family names', () => {
    expect(
      memberDisplayName({ resourceType: 'Patient', name: [{ given: ['Mei'], family: 'Shen' }] }),
    ).toBe('Mei Shen');
  });

  it('copes with a missing name', () => {
    expect(memberDisplayName({ resourceType: 'Patient' })).toBe('Unnamed member');
  });
});

describe('ageInYears', () => {
  it('counts whole years, before and after the birthday', () => {
    expect(ageInYears('2018-04-30', today)).toBe(8);
    expect(ageInYears('2018-12-24', today)).toBe(7);
    expect(ageInYears('2018-12-23', today)).toBe(8);
  });

  it('is undefined without a birth date', () => {
    expect(ageInYears(undefined, today)).toBeUndefined();
  });
});

describe('parseTypedDate', () => {
  it('reads US-style dates with any common separator', () => {
    expect(parseTypedDate('3/14/1985', today)).toBe('1985-03-14');
    expect(parseTypedDate('03-14-1985', today)).toBe('1985-03-14');
    expect(parseTypedDate(' 3.14.1985 ', today)).toBe('1985-03-14');
    expect(parseTypedDate('03141985', today)).toBe('1985-03-14');
    expect(parseTypedDate('031485', today)).toBe('1985-03-14');
  });

  it('reads ISO dates', () => {
    expect(parseTypedDate('1985-03-14', today)).toBe('1985-03-14');
  });

  it('puts two-digit years in the past', () => {
    expect(parseTypedDate('3/14/85', today)).toBe('1985-03-14');
    expect(parseTypedDate('3/14/18', today)).toBe('2018-03-14');
    expect(parseTypedDate('3/14/26', today)).toBe('2026-03-14');
    expect(parseTypedDate('3/14/27', today)).toBe('1927-03-14');
  });

  it('rejects dates that do not exist', () => {
    expect(parseTypedDate('2/30/2020', today)).toBeNull();
    expect(parseTypedDate('13/1/2020', today)).toBeNull();
    expect(parseTypedDate('14/3/1985', today)).toBeNull();
    expect(parseTypedDate('March 14', today)).toBeNull();
    expect(parseTypedDate('', today)).toBeNull();
  });
});

describe('formatBirthDate', () => {
  it('spells the month out, whatever the time zone', () => {
    expect(formatBirthDate('1985-03-14')).toBe('Mar 14, 1985');
    expect(formatBirthDate('2005-11-01')).toBe('Nov 1, 2005');
  });
});

describe('editing a member', () => {
  it('reads and changes the name and birth date, keeping everything else', () => {
    const patient = {
      resourceType: 'Patient' as const,
      id: 'p1',
      gender: 'female' as const,
      name: [
        { use: 'official' as const, given: ['Mei'], family: 'Shen', prefix: ['Dr.'] },
        { use: 'nickname' as const, given: ['Mimi'] },
      ],
      birthDate: '1990-01-02',
    };
    expect(memberInputOf(patient)).toEqual({
      firstName: 'Mei',
      lastName: 'Shen',
      birthDate: '1990-01-02',
    });
    const edited = applyMemberInput(patient, {
      firstName: ' Mei Lin ',
      lastName: '',
      birthDate: '',
    });
    expect(edited.name).toEqual([
      { use: 'official', given: ['Mei', 'Lin'], prefix: ['Dr.'] },
      { use: 'nickname', given: ['Mimi'] },
    ]);
    expect(edited.birthDate).toBeUndefined();
    expect(edited.gender).toBe('female');
    expect(patient.birthDate).toBe('1990-01-02');
  });
});
