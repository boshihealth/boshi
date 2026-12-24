import { sourceUri } from '@boshi/fhir-model';
import type {
  Encounter,
  Provenance,
  QuestionnaireResponse,
  VisionPrescription,
} from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { newUuid } from './uuid.ts';
import {
  buildVisionPrescriptionResponse,
  emptyVisionPrescription,
  parseLensNumber,
  validateVisionPrescription,
  visionPrescriptionFromResponse,
  visionPrescriptionQuestionnaire,
  type VisionPrescriptionInput,
} from './vision-prescription.ts';

const patient = { reference: 'Patient/jane', display: 'Jane Doe' };
const parent = { reference: 'Practitioner/john' };
const NOW = '2026-12-23T10:00:00.000Z';

function sequentialIds() {
  let n = 0;
  return () => `id-${String(++n)}`;
}

const glasses: VisionPrescriptionInput = {
  ...emptyVisionPrescription(),
  date: '2026-11-02',
  doctor: 'Dr. Ada Lee',
  right: { sphere: '-1.25', cylinder: '-0.50', axis: '180', add: '' },
  left: { sphere: '−1.00', cylinder: '', axis: '', add: '' },
  notes: 'Wear for school and screens.',
};

function convert(input: VisionPrescriptionInput, response?: Partial<QuestionnaireResponse>) {
  const qr = { ...buildVisionPrescriptionResponse(input, patient, NOW, parent), ...response };
  const bundle = visionPrescriptionFromResponse(qr, { now: NOW, newId: sequentialIds() });
  const find = (type: string) =>
    bundle.entry?.find((e) => e.resource?.resourceType === type)?.resource;
  return {
    bundle,
    qr: find('QuestionnaireResponse') as QuestionnaireResponse | undefined,
    encounter: find('Encounter') as Encounter | undefined,
    prescription: find('VisionPrescription') as VisionPrescription | undefined,
    provenance: find('Provenance') as Provenance | undefined,
  };
}

describe('parseLensNumber', () => {
  it('reads numbers as written on prescriptions', () => {
    expect(parseLensNumber('-1.25')).toBe(-1.25);
    expect(parseLensNumber('+0.50')).toBe(0.5);
    expect(parseLensNumber('−2')).toBe(-2);
    expect(parseLensNumber('1,75')).toBe(1.75);
    expect(parseLensNumber('.5')).toBe(0.5);
    expect(parseLensNumber(' 90 ')).toBe(90);
  });

  it('reads plano as zero', () => {
    expect(parseLensNumber('Plano')).toBe(0);
    expect(parseLensNumber('PL')).toBe(0);
    expect(parseLensNumber('DS')).toBe(0);
  });

  it('tells empty apart from not a number', () => {
    expect(parseLensNumber('  ')).toBeUndefined();
    expect(parseLensNumber('abc')).toBeNull();
    expect(parseLensNumber('1.2.3')).toBeNull();
    expect(parseLensNumber('-')).toBeNull();
  });
});

describe('validateVisionPrescription', () => {
  const today = new Date('2026-12-23T12:00:00Z');

  it('accepts a complete prescription', () => {
    expect(validateVisionPrescription(glasses, today)).toEqual({});
  });

  it('needs a date that is not in the future', () => {
    expect(validateVisionPrescription({ ...glasses, date: '' }, today).date).toBeDefined();
    expect(validateVisionPrescription({ ...glasses, date: '2027-01-05' }, today).date).toBe(
      'The date cannot be in the future.',
    );
  });

  it('needs numbers for at least one eye', () => {
    const errors = validateVisionPrescription(
      { ...emptyVisionPrescription(), date: '2026-11-02' },
      today,
    );
    expect(errors.form).toBe('Add the numbers for at least one eye.');
  });

  it('explains bad numbers per eye', () => {
    const bad = (right: Partial<VisionPrescriptionInput['right']>) =>
      validateVisionPrescription({ ...glasses, right: { ...glasses.right, ...right } }, today)
        .right;
    expect(bad({ sphere: 'abc' })).toBe('Sphere should be a number, like -1.25.');
    expect(bad({ sphere: '-45' })).toBe('Sphere should be between -30 and 30.');
    expect(bad({ axis: '200' })).toBe('Axis should be between 0 and 180.');
    expect(bad({ axis: '90.5' })).toBe('Axis should be a whole number, from 0 to 180.');
    expect(bad({ axis: '' })).toBe('Add the axis that goes with the cylinder.');
    expect(bad({ cylinder: '0', axis: '' })).toBeUndefined();
  });
});

describe('buildVisionPrescriptionResponse', () => {
  it('answers the questionnaire items by linkId, skipping empty fields', () => {
    const qr = buildVisionPrescriptionResponse(glasses, patient, NOW, parent);
    expect(qr.questionnaire).toBe(visionPrescriptionQuestionnaire.url);
    expect(qr.status).toBe('completed');
    expect(qr.subject).toEqual(patient);
    expect(qr.author).toEqual(parent);
    expect(qr.meta?.source).toBe(sourceUri('manual'));
    expect(qr.item?.map((i) => i.linkId)).toEqual([
      'date',
      'doctor',
      'product',
      'right-eye',
      'left-eye',
      'notes',
    ]);
    const right = qr.item?.find((i) => i.linkId === 'right-eye');
    expect(right?.item).toEqual([
      { linkId: 'right-eye.sphere', answer: [{ valueDecimal: -1.25 }] },
      { linkId: 'right-eye.cylinder', answer: [{ valueDecimal: -0.5 }] },
      { linkId: 'right-eye.axis', answer: [{ valueInteger: 180 }] },
    ]);
  });

  it('only uses linkIds the questionnaire defines', () => {
    const defined = new Set<string>();
    const walk = (items: typeof visionPrescriptionQuestionnaire.item) => {
      for (const i of items ?? []) {
        defined.add(i.linkId);
        walk(i.item);
      }
    };
    walk(visionPrescriptionQuestionnaire.item);
    const used: string[] = [];
    const walkQr = (items: QuestionnaireResponse['item']) => {
      for (const i of items ?? []) {
        used.push(i.linkId);
        walkQr(i.item);
      }
    };
    walkQr(buildVisionPrescriptionResponse(glasses, patient, NOW).item);
    expect(used.every((id) => defined.has(id))).toBe(true);
  });
});

describe('visionPrescriptionFromResponse', () => {
  it('makes one transaction with the response, encounter, prescription and provenance', () => {
    const { bundle } = convert(glasses);
    expect(bundle.type).toBe('transaction');
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual([
      'QuestionnaireResponse',
      'Encounter',
      'VisionPrescription',
      'Provenance',
    ]);
    for (const entry of bundle.entry ?? []) {
      expect(entry.fullUrl).toMatch(/^urn:uuid:/);
      expect(entry.request).toEqual({ method: 'POST', url: entry.resource?.resourceType });
      expect(entry.resource?.meta?.source).toBe(sourceUri('manual'));
    }
  });

  it('writes the glasses prescription per eye', () => {
    const { prescription, encounter } = convert(glasses);
    expect(prescription).toMatchObject({
      status: 'active',
      created: NOW,
      dateWritten: '2026-11-02',
      patient,
      prescriber: { display: 'Dr. Ada Lee' },
      encounter: { reference: 'urn:uuid:id-2' },
    });
    expect(prescription?.lensSpecification).toEqual([
      {
        product: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct',
              code: 'lens',
              display: 'Glasses',
            },
          ],
          text: 'Glasses',
        },
        eye: 'right',
        sphere: -1.25,
        cylinder: -0.5,
        axis: 180,
        note: [{ text: 'Wear for school and screens.' }],
      },
      expect.objectContaining({ eye: 'left', sphere: -1 }),
    ]);
    expect(encounter).toMatchObject({
      status: 'finished',
      class: { code: 'AMB' },
      subject: patient,
      period: { start: '2026-11-02', end: '2026-11-02' },
      participant: [{ individual: { display: 'Dr. Ada Lee' } }],
    });
  });

  it('uses power for contact lenses and leaves out an eye with no numbers', () => {
    const { prescription } = convert({
      ...glasses,
      product: 'contact',
      left: { sphere: '', cylinder: '', axis: '', add: '' },
    });
    expect(prescription?.lensSpecification).toHaveLength(1);
    const right = prescription?.lensSpecification[0];
    expect(right?.product.coding?.[0]?.code).toBe('contact');
    expect(right?.power).toBe(-1.25);
    expect(right?.sphere).toBeUndefined();
  });

  it('marks the prescriber as unknown when no doctor was typed', () => {
    const { prescription, encounter } = convert({ ...glasses, doctor: '  ' });
    expect(prescription?.prescriber.display).toBeUndefined();
    expect(prescription?.prescriber.extension?.[0]?.valueCode).toBe('unknown');
    expect(encounter?.participant).toBeUndefined();
  });

  it('links everything through the provenance and the response', () => {
    const { qr, provenance } = convert(glasses);
    expect(qr?.encounter).toEqual({ reference: 'urn:uuid:id-2' });
    expect(provenance?.target).toEqual([
      { reference: 'urn:uuid:id-2' },
      { reference: 'urn:uuid:id-3' },
      { reference: 'urn:uuid:id-1' },
    ]);
    expect(provenance?.entity).toEqual([{ role: 'source', what: { reference: 'urn:uuid:id-1' } }]);
    expect(provenance?.agent[0]?.who).toEqual(parent);
    expect(provenance?.recorded).toBe(NOW);
  });

  it('references a response that is already saved, as a bot would receive it', () => {
    const { bundle, provenance } = convert(glasses, { id: 'qr-1' });
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual([
      'Encounter',
      'VisionPrescription',
      'Provenance',
    ]);
    expect(provenance?.entity?.[0]?.what).toEqual({ reference: 'QuestionnaireResponse/qr-1' });
    expect(provenance?.target).toHaveLength(2);
  });

  it('falls back to the subject as author', () => {
    const qr = buildVisionPrescriptionResponse(glasses, patient, NOW);
    const bundle = visionPrescriptionFromResponse(qr, { now: NOW });
    const provenance = bundle.entry?.[3]?.resource as Provenance;
    expect(provenance.agent[0]?.who).toEqual(patient);
  });

  it('rejects responses it cannot convert', () => {
    const qr = buildVisionPrescriptionResponse(glasses, patient, NOW);
    expect(() =>
      visionPrescriptionFromResponse({ ...qr, questionnaire: 'https://example.org/q' }),
    ).toThrow(/Not a vision prescription/);
    expect(() =>
      visionPrescriptionFromResponse({ ...qr, subject: { reference: 'Group/1' } }),
    ).toThrow(/no Patient/);
    expect(() =>
      visionPrescriptionFromResponse({ ...qr, item: qr.item?.filter((i) => i.linkId !== 'date') }),
    ).toThrow(/no prescription date/);
    expect(() =>
      visionPrescriptionFromResponse({
        ...qr,
        item: qr.item?.filter((i) => !i.linkId.endsWith('-eye')),
      }),
    ).toThrow(/no lens values/);
  });
});

describe('newUuid', () => {
  it('makes distinct version 4 UUIDs', () => {
    const a = newUuid();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newUuid()).not.toBe(a);
  });
});
