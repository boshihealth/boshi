import type { Observation } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  buildMeasurement,
  convert,
  describeChange,
  measurementInput,
  pointsInRange,
  toPoints,
  validateValue,
  WEIGHT,
  withMeasurement,
} from './measurements.ts';

const patient = { reference: 'Patient/jane' };

describe('weight units', () => {
  it('converts between pounds and kilograms', () => {
    expect(convert(WEIGHT, 150, '[lb_av]', 'kg')).toBe(68);
    expect(convert(WEIGHT, 68, 'kg', '[lb_av]')).toBe(149.9);
    expect(convert(WEIGHT, 42.5, 'kg', 'kg')).toBe(42.5);
  });

  it('catches missing and unlikely values', () => {
    expect(validateValue(WEIGHT, undefined, 'kg')).toBe('Add the weight.');
    expect(validateValue(WEIGHT, 1500, '[lb_av]')).toMatch(/looks unlikely/);
    expect(validateValue(WEIGHT, 7.2, '[lb_av]')).toBeUndefined();
  });
});

describe('buildMeasurement', () => {
  it('builds a US Core body weight Observation marked as entered by hand', () => {
    const obs = buildMeasurement(
      WEIGHT,
      patient,
      { value: 136.44, unit: '[lb_av]', effective: '2026-12-20T08:00:00.000Z' },
      { reference: 'Patient/mom' },
    );
    expect(obs).toMatchObject({
      resourceType: 'Observation',
      status: 'final',
      meta: {
        source: 'https://boshihealth.com/fhir/source/manual',
        profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-body-weight'],
      },
      category: [{ coding: [{ code: 'vital-signs' }] }],
      code: { coding: [{ system: 'http://loinc.org', code: '29463-7' }] },
      subject: patient,
      effectiveDateTime: '2026-12-20T08:00:00.000Z',
      performer: [{ reference: 'Patient/mom' }],
      valueQuantity: {
        value: 136.4,
        unit: 'lb',
        system: 'http://unitsofmeasure.org',
        code: '[lb_av]',
      },
    });
  });
});

describe('toPoints', () => {
  const obs = (
    id: string,
    value: number,
    code: string,
    when: string,
    extra: Partial<Observation> = {},
  ) =>
    ({
      ...buildMeasurement(WEIGHT, patient, { value, unit: code, effective: when }),
      id,
      ...extra,
    }) satisfies Observation;

  it('shows every entry in one unit, oldest first, leaving out mistakes', () => {
    const points = toPoints(
      WEIGHT,
      [
        obs('b', 62, 'kg', '2026-12-10T00:00:00Z'),
        obs('a', 140, '[lb_av]', '2026-12-01T00:00:00Z'),
        obs('c', 1, 'kg', '2026-12-11T00:00:00Z', { status: 'entered-in-error' }),
        obs('d', 138, '[lb_av]', '2026-12-12T00:00:00Z', {
          meta: { source: 'https://boshihealth.com/fhir/source/epic|https://x' },
        }),
      ],
      '[lb_av]',
    );
    expect(points.map((p) => [p.id, p.value, p.manual])).toEqual([
      ['a', 140, true],
      ['b', 136.7, true],
      ['d', 138, false],
    ]);
    expect(points[2]?.sourceLabel).toBe('From a patient portal');
  });

  it('keeps only the points in the chosen range and describes the change', () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const points = toPoints(
      WEIGHT,
      [
        obs('old', 150, '[lb_av]', '2026-01-01T00:00:00Z'),
        obs('a', 137, '[lb_av]', '2026-12-01T00:00:00Z'),
        obs('b', 136.4, '[lb_av]', '2026-12-22T00:00:00Z'),
      ],
      '[lb_av]',
    );
    const month = pointsInRange(points, '30d', now);
    expect(month.map((p) => p.id)).toEqual(['a', 'b']);
    expect(pointsInRange(points, 'all', now)).toHaveLength(3);
    expect(describeChange(month, 'lb', 1, 'the last 30 days')).toBe(
      '−0.6 lb over the last 30 days',
    );
    expect(describeChange(month.slice(0, 1), 'lb', 1, 'x')).toBeUndefined();
  });
});

describe('correcting an entry', () => {
  it('updates the same Observation with the new value and time, keeping the rest', () => {
    const logged: Observation = {
      ...buildMeasurement(
        WEIGHT,
        patient,
        { value: 41, unit: 'kg', effective: '2026-12-01T09:00:00.000Z' },
        { reference: 'Practitioner/alice' },
      ),
      id: 'obs1',
    };
    expect(measurementInput(WEIGHT, logged)).toEqual({
      value: 41,
      unit: 'kg',
      effective: '2026-12-01T09:00:00.000Z',
    });
    const fixed = withMeasurement(WEIGHT, logged, {
      value: 92.46,
      unit: '[lb_av]',
      effective: '2026-12-02T09:00:00.000Z',
    });
    expect(fixed.id).toBe('obs1');
    expect(fixed.performer).toEqual(logged.performer);
    expect(fixed.meta).toEqual(logged.meta);
    expect(fixed.effectiveDateTime).toBe('2026-12-02T09:00:00.000Z');
    expect(fixed.valueQuantity).toEqual({
      value: 92.5,
      unit: 'lb',
      system: 'http://unitsofmeasure.org',
      code: '[lb_av]',
    });
  });
});
