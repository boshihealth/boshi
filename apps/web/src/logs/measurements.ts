import {
  MeasurementLoinc,
  parseSourceUri,
  sourceUri,
  UCUM_SYSTEM,
  US_CORE_BODY_WEIGHT_PROFILE,
  VITAL_SIGNS_CATEGORY,
} from '@boshi/fhir-model';
import type { Coding, Observation, Patient, Reference } from '@medplum/fhirtypes';
import type { PersonReference } from '../home/profile.ts';

/**
 * The measurements a parent can log by hand, as a small registry. Adding blood pressure later
 * means adding an entry here (with two fields, systolic and diastolic, stored as components);
 * the Logs tab, the "Log data" menu and Home's shortcuts all read from this list.
 */

export interface MeasurementUnit {
  /** UCUM code, e.g. '[lb_av]'. */
  readonly code: string;
  /** Short label shown to parents, e.g. 'lb'. */
  readonly label: string;
  /** How many of the type's base unit one of this unit is (the base unit has 1). */
  readonly toBase: number;
}

export interface MeasurementType {
  /** Stable id, used in URLs and storage keys. */
  readonly id: string;
  /** Plain label, e.g. 'Weight'. */
  readonly label: string;
  /** What the "log" action says, e.g. 'Log weight'. */
  readonly actionLabel: string;
  readonly code: Coding;
  readonly category: Coding;
  readonly profile?: string;
  /** Units the parent can pick from; the first is the base unit every conversion goes through. */
  readonly units: readonly MeasurementUnit[];
  /** The unit used until the parent picks one. */
  readonly defaultUnit: string;
  /** Decimal places to show and keep. */
  readonly decimals: number;
  /** Sensible bounds in the base unit, to catch typos (e.g. 1500 lb). */
  readonly min: number;
  readonly max: number;
  /** How its chart is drawn. Line for values that drift; a range style can come with blood pressure. */
  readonly chart: 'line';
}

const KG_PER_LB = 0.45359237;

export const WEIGHT: MeasurementType = {
  id: 'weight',
  label: 'Weight',
  actionLabel: 'Log weight',
  code: MeasurementLoinc.bodyWeight,
  category: VITAL_SIGNS_CATEGORY,
  profile: US_CORE_BODY_WEIGHT_PROFILE,
  units: [
    { code: 'kg', label: 'kg', toBase: 1 },
    { code: '[lb_av]', label: 'lb', toBase: KG_PER_LB },
  ],
  // Boshi is US-first, so pounds until the parent picks kilograms.
  defaultUnit: '[lb_av]',
  decimals: 1,
  min: 0.2,
  max: 450,
  chart: 'line',
};

export const MEASUREMENT_TYPES: readonly MeasurementType[] = [WEIGHT];

export function unitOf(type: MeasurementType, code: string): MeasurementUnit | undefined {
  return type.units.find((u) => u.code === code);
}

/** Converts a value between two of a type's units, rounded to the type's decimals. */
export function convert(type: MeasurementType, value: number, from: string, to: string): number {
  const fromUnit = unitOf(type, from);
  const toUnit = unitOf(type, to);
  if (!fromUnit || !toUnit) {
    throw new Error(`Unknown unit for ${type.label}: ${!fromUnit ? from : to}`);
  }
  return round((value * fromUnit.toBase) / toUnit.toBase, type.decimals);
}

export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Checks a typed value. Returns an error message, or undefined if it is fine. */
export function validateValue(
  type: MeasurementType,
  value: number | string | undefined,
  unit: string,
): string | undefined {
  if (value === undefined || value === '' || typeof value !== 'number' || Number.isNaN(value)) {
    return `Add the ${type.label.toLowerCase()}.`;
  }
  const u = unitOf(type, unit);
  if (!u) {
    return 'Pick a unit.';
  }
  const base = value * u.toBase;
  if (base < type.min || base > type.max) {
    return `That ${type.label.toLowerCase()} looks unlikely. Check the number and the unit.`;
  }
  return undefined;
}

export interface MeasurementInput {
  value: number;
  unit: string;
  /** ISO date-time of when it was measured. */
  effective: string;
}

/** Builds a vital-signs Observation for a value logged by hand (US Core profile where one exists). */
export function buildMeasurement(
  type: MeasurementType,
  patient: Patient | Reference<Patient>,
  input: MeasurementInput,
  performer?: PersonReference,
): Observation {
  const unit = unitOf(type, input.unit);
  if (!unit) {
    throw new Error(`Unknown unit for ${type.label}: ${input.unit}`);
  }
  const subject =
    'resourceType' in patient
      ? { reference: `Patient/${patient.id ?? ''}` }
      : { reference: patient.reference };
  return {
    resourceType: 'Observation',
    meta: {
      source: sourceUri('manual'),
      ...(type.profile ? { profile: [type.profile] } : {}),
    },
    status: 'final',
    category: [{ coding: [type.category] }],
    code: { coding: [type.code], text: type.label },
    subject,
    effectiveDateTime: input.effective,
    ...(performer ? { performer: [performer] } : {}),
    valueQuantity: {
      value: round(input.value, type.decimals),
      unit: unit.label,
      system: UCUM_SYSTEM,
      code: unit.code,
    },
  };
}

/**
 * The same Observation with a corrected value or time. It is updated in place (same id), so
 * Medplum keeps the old value in the record's history (Key Logic 1); who logged it, its profile
 * and where it came from are kept.
 */
export function withMeasurement(
  type: MeasurementType,
  existing: Observation,
  input: MeasurementInput,
): Observation {
  const unit = unitOf(type, input.unit);
  if (!unit) {
    throw new Error(`Unknown unit for ${type.label}: ${input.unit}`);
  }
  const updated: Observation = {
    ...existing,
    effectiveDateTime: input.effective,
    valueQuantity: {
      value: round(input.value, type.decimals),
      unit: unit.label,
      system: UCUM_SYSTEM,
      code: unit.code,
    },
  };
  delete updated.effectivePeriod;
  return updated;
}

/** The value and unit an entry was logged in, to fill the edit form; undefined if unreadable. */
export function measurementInput(
  type: MeasurementType,
  obs: Observation,
): MeasurementInput | undefined {
  const q = obs.valueQuantity;
  const unit = q?.code ?? unitFromLabel(type, q?.unit);
  const effective = obs.effectiveDateTime ?? obs.effectivePeriod?.start ?? obs.issued;
  if (q?.value === undefined || !unit || !unitOf(type, unit) || !effective) {
    return undefined;
  }
  return { value: q.value, unit, effective };
}

/** Search parameters for one member's entries of a type, newest first. */
export function measurementSearch(
  type: MeasurementType,
  patientId: string,
): Record<string, string> {
  return {
    patient: `Patient/${patientId}`,
    code: `${type.code.system ?? ''}|${type.code.code ?? ''}`,
    _sort: '-date',
    _count: '1000',
  };
}

/** One logged value, ready to show: in the parent's chosen unit, with its date. */
export interface MeasurementPoint {
  id: string;
  /** Milliseconds since 1970, for the chart. */
  time: number;
  value: number;
  /** True when it was entered by hand in Boshi (only those can be deleted here). */
  manual: boolean;
  /** Where it came from, in plain words. */
  sourceLabel: string;
  observation: Observation;
}

/** Turns Observations into points in the given unit, oldest first, skipping ones marked as mistakes. */
export function toPoints(
  type: MeasurementType,
  observations: readonly Observation[],
  displayUnit: string,
): MeasurementPoint[] {
  const points: MeasurementPoint[] = [];
  for (const obs of observations) {
    if (obs.status === 'entered-in-error' || obs.status === 'cancelled') {
      continue;
    }
    const q = obs.valueQuantity;
    const when = obs.effectiveDateTime ?? obs.effectivePeriod?.start ?? obs.issued;
    const fromCode = q?.code ?? unitFromLabel(type, q?.unit);
    if (q?.value === undefined || !when || !fromCode || !unitOf(type, fromCode)) {
      continue;
    }
    const plugin = obs.meta?.source ? parseSourceUri(obs.meta.source)?.plugin : undefined;
    points.push({
      id: obs.id ?? '',
      time: Date.parse(when),
      value: convert(type, q.value, fromCode, displayUnit),
      manual: plugin === 'manual',
      sourceLabel: sourceLabel(plugin),
      observation: obs,
    });
  }
  return points.filter((p) => !Number.isNaN(p.time)).sort((a, b) => a.time - b.time);
}

function unitFromLabel(type: MeasurementType, label: string | undefined): string | undefined {
  if (!label) {
    return undefined;
  }
  const l = label.toLowerCase();
  const aliases: Record<string, string> = { lbs: '[lb_av]', pounds: '[lb_av]', kilograms: 'kg' };
  return type.units.find((u) => u.label === l || u.code === label)?.code ?? aliases[l];
}

function sourceLabel(plugin: string | undefined): string {
  if (plugin === 'manual') {
    return 'Entered by hand';
  }
  if (plugin === 'epic') {
    return 'From a patient portal';
  }
  return plugin ? `From ${plugin}` : 'Imported';
}

export const RANGES = [
  { value: '7d', label: '7 days', days: 7 },
  { value: '30d', label: '30 days', days: 30 },
  { value: '1y', label: '1 year', days: 365 },
  { value: 'all', label: 'All', days: undefined },
] as const;
export type RangeValue = (typeof RANGES)[number]['value'];

/** The points inside a time range ending now. */
export function pointsInRange(
  points: readonly MeasurementPoint[],
  range: RangeValue,
  now = Date.now(),
): MeasurementPoint[] {
  const days = RANGES.find((r) => r.value === range)?.days;
  if (days === undefined) {
    return [...points];
  }
  const from = now - days * 24 * 60 * 60 * 1000;
  return points.filter((p) => p.time >= from && p.time <= now);
}

/** "-0.6 lb over 30 days", from the first to the last point in the range; undefined if under two points. */
export function describeChange(
  points: readonly MeasurementPoint[],
  unitLabel: string,
  decimals: number,
  rangeLabel: string,
): string | undefined {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.length < 2) {
    return undefined;
  }
  const diff = round(last.value - first.value, decimals);
  if (diff === 0) {
    return `No change over ${rangeLabel}`;
  }
  const sign = diff > 0 ? '+' : '−';
  return `${sign}${Math.abs(diff).toFixed(decimals)} ${unitLabel} over ${rangeLabel}`;
}

const unitKey = (type: MeasurementType) => `boshi.unit.${type.id}`;

/** The unit this device last used for a type, or the type's default. */
export function readPreferredUnit(type: MeasurementType): string {
  try {
    const stored = localStorage.getItem(unitKey(type));
    if (stored && unitOf(type, stored)) {
      return stored;
    }
  } catch {
    // Storage can be blocked (private browsing); fall back to the default.
  }
  return type.defaultUnit;
}

export function storePreferredUnit(type: MeasurementType, unit: string): void {
  try {
    localStorage.setItem(unitKey(type), unit);
  } catch {
    // The choice just won't survive a reload.
  }
}
