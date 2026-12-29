import { sourceUri } from '@boshi/fhir-model';
import type { CareTeam, Patient, Practitioner, PractitionerRole } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  alsoSeesLabel,
  careTeamPractitionerIds,
  familyCareTeam,
  membersSeeing,
  newFamilyCareTeam,
  parsePersonName,
  phoneHref,
  providerDirectory,
  providersFromRecords,
  specialtyConcept,
  validateProvider,
  withoutPractitioner,
  withPractitioner,
} from './providers.ts';

const manual = { source: sourceUri('manual') };
const lin: Practitioner = {
  resourceType: 'Practitioner',
  id: 'lin',
  meta: manual,
  name: [{ text: 'Dr. Elena Lin, MD', family: 'Lin' }],
};
const patel: Practitioner = {
  resourceType: 'Practitioner',
  id: 'patel',
  name: [{ given: ['Priya'], family: 'Patel', prefix: ['Dr.'] }],
  telecom: [{ system: 'phone', value: '415-555-0148' }],
};
const hana: Patient = { resourceType: 'Patient', id: 'hana', name: [{ given: ['Hana'] }] };

describe('parsePersonName', () => {
  it('splits a typed name and keeps it as typed', () => {
    expect(parsePersonName('  Dr.  Elena  Lin, MD ')).toEqual({
      use: 'official',
      text: 'Dr. Elena Lin, MD',
      prefix: ['Dr.'],
      given: ['Elena'],
      family: 'Lin',
      suffix: ['MD'],
    });
    expect(parsePersonName('Okafor')).toEqual({
      use: 'official',
      text: 'Okafor',
      family: 'Okafor',
    });
  });
});

describe('providerDirectory', () => {
  it('joins each doctor with their role, clinic and office', () => {
    const role: PractitionerRole = {
      resourceType: 'PractitionerRole',
      id: 'r1',
      meta: manual,
      practitioner: { reference: 'Practitioner/lin' },
      organization: { reference: 'Organization/o1' },
      location: [{ reference: 'Location/l1' }],
      specialty: [specialtyConcept('pediatrics')],
      telecom: [{ system: 'phone', value: '(415) 555-0192' }],
    };
    const directory = providerDirectory({
      practitioners: [lin, patel],
      roles: [role],
      organizations: [{ resourceType: 'Organization', id: 'o1', name: 'Cedar Grove Clinic' }],
      locations: [
        { resourceType: 'Location', id: 'l1', address: { text: '420 Maple Ave, Suite 210' } },
      ],
    });
    expect(directory.get('lin')).toMatchObject({
      name: 'Dr. Elena Lin, MD',
      specialty: 'Pediatrics',
      clinic: 'Cedar Grove Clinic',
      address: '420 Maple Ave, Suite 210',
      phone: '(415) 555-0192',
      manual: true,
    });
    expect(directory.get('patel')).toMatchObject({
      name: 'Dr. Priya Patel',
      phone: '415-555-0148',
      manual: false,
    });
  });
});

describe('specialtyConcept', () => {
  it('codes a known specialty with NUCC and keeps anything else as text', () => {
    expect(specialtyConcept('Dentist')).toEqual({
      coding: [
        {
          system: 'http://nucc.org/provider-taxonomy',
          code: '1223G0001X',
          display: 'General Practice Dentistry',
        },
      ],
      text: 'Dentist',
    });
    expect(specialtyConcept(' Sleep coach ')).toEqual({ text: 'Sleep coach' });
  });
});

describe('care teams', () => {
  it('adds and removes a doctor, once, and marks an empty team inactive', () => {
    const team = newFamilyCareTeam(hana, 'Hana');
    expect(team).toMatchObject({
      status: 'active',
      name: "Hana's care team",
      subject: { reference: 'Patient/hana' },
      meta: manual,
    });
    const withLin = withPractitioner(withPractitioner(team, lin), lin);
    expect(withLin.participant).toEqual([
      {
        role: [
          {
            coding: [
              {
                system: 'http://snomed.info/sct',
                code: '223366009',
                display: 'Healthcare professional (occupation)',
              },
            ],
            text: 'Care provider',
          },
        ],
        member: { reference: 'Practitioner/lin', display: 'Dr. Elena Lin, MD' },
      },
    ]);
    const both = withPractitioner(withLin, patel);
    expect(careTeamPractitionerIds(both)).toEqual(['lin', 'patel']);
    const withoutLin = withoutPractitioner(both, ['lin']);
    expect(careTeamPractitionerIds(withoutLin)).toEqual(['patel']);
    expect(withoutPractitioner(withoutLin, ['patel']).status).toBe('inactive');
    expect(withPractitioner(withoutPractitioner(withoutLin, ['patel']), lin).status).toBe('active');
  });

  it("finds the family's own team, not a portal's", () => {
    const portal: CareTeam = {
      resourceType: 'CareTeam',
      id: 'p',
      status: 'active',
      subject: { reference: 'Patient/hana' },
    };
    const ours: CareTeam = { ...newFamilyCareTeam(hana, 'Hana'), id: 'ours' };
    expect(familyCareTeam([portal, ours], 'hana')?.id).toBe('ours');
    expect(familyCareTeam([portal], 'hana')).toBeUndefined();
  });

  it('works out who else sees a doctor, through roles too', () => {
    const teams: CareTeam[] = [
      withPractitioner(newFamilyCareTeam(hana, 'Hana'), lin),
      {
        resourceType: 'CareTeam',
        status: 'active',
        subject: { reference: 'Patient/kenji' },
        participant: [{ member: { reference: 'PractitionerRole/r1' } }],
      },
      {
        resourceType: 'CareTeam',
        status: 'inactive',
        subject: { reference: 'Patient/maya' },
        participant: [{ member: { reference: 'Practitioner/lin' } }],
      },
    ];
    const roles: PractitionerRole[] = [
      {
        resourceType: 'PractitionerRole',
        id: 'r1',
        practitioner: { reference: 'Practitioner/lin' },
      },
    ];
    expect([...membersSeeing(['lin'], teams, roles)]).toEqual(['hana', 'kenji']);
    expect(alsoSeesLabel(['Kenji'])).toBe('Also sees Kenji');
    expect(alsoSeesLabel(['Hana', 'Kenji', 'Maya'])).toBe('Also sees Hana, Kenji and Maya');
    expect(alsoSeesLabel([])).toBeUndefined();
  });

  it('suggests doctors named in records who are not on the team yet', () => {
    const directory = providerDirectory({
      practitioners: [lin, patel],
      roles: [],
      organizations: [],
      locations: [],
    });
    const found = providersFromRecords(
      [
        { reference: 'Practitioner/patel' },
        { reference: 'Practitioner/lin' },
        { reference: 'Practitioner/patel' },
        { display: 'Someone typed' },
        undefined,
      ],
      directory,
      ['lin'],
    );
    expect(found.map((p) => p.id)).toEqual(['patel']);
  });
});

describe('form and links', () => {
  it('needs a name and a believable phone number', () => {
    const input = { name: '', specialty: '', clinic: '', address: '', phone: '' };
    expect(validateProvider(input)).toBe("Enter the provider's name.");
    expect(validateProvider({ ...input, name: 'Dr. Lin', phone: 'call' })).toBe(
      'Check the phone number.',
    );
    expect(validateProvider({ ...input, name: 'Dr. Lin', phone: '415 555 0192' })).toBeUndefined();
  });

  it('makes call links only when there is something to use', () => {
    expect(phoneHref('(415) 555-0192')).toBe('tel:4155550192');
    expect(phoneHref('+1 415 555 0192')).toBe('tel:+14155550192');
    expect(phoneHref(undefined)).toBeUndefined();
  });
});
