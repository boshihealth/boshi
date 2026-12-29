import { BLOOD_TYPE_CODE, CodeSystems, parseSourceUri } from '@boshi/fhir-model';
import { isHidden } from '@boshi/forms';
import type {
  CodeableConcept,
  DiagnosticReport,
  Observation,
  ObservationComponent,
  Quantity,
} from '@medplum/fhirtypes';
import { conceptName, describeSource, formatRecordDate, isMistake } from '../member/records.ts';
import type { VersionView } from '../member/versions.ts';

/**
 * Lab results in plain words. Boshi shows only what the lab sent: its value, its normal range and
 * its own "high" or "low". It never works out for itself whether a result is normal.
 */

/** One test's result on one day. */
export interface LabResult {
  id: string;
  /** Equal for the same test on different days. */
  test: string;
  name: string;
  /** e.g. "5.4 %", "< 0.01 ng/mL", "Negative". */
  value: string;
  /** Set when it was measured in numbers, even "< 5": the unit, or empty for none. */
  measuredIn?: string;
  /** The test's full LOINC name, to tell apart two tests a lab gives the same short name. */
  fullName?: string;
  /** Only an exact number can go on a chart. */
  number?: { value: number; unit: string; decimals: number };
  /** What the lab flagged it as, e.g. "High". Nothing if it didn't. */
  flag?: string;
  /** The lab's normal range, e.g. "4–5.6 %". */
  range?: string;
  /** "Not final yet" or "Corrected". */
  status?: string;
  note?: string;
  date?: string;
  source?: string;
}

/** Results that came together: a lab report, or the ones from one day that had no report. */
export interface LabPanel {
  id: string;
  title: string;
  date?: string;
  /** The lab or doctor it is from. */
  from: string[];
  results: LabResult[];
  /** The lab's or doctor's written conclusion. */
  conclusion?: string;
}

/** HL7's codes for results a lab flags. Anything else (normal, positive, …) gets no flag. */
const FLAGS: Record<string, string> = {
  H: 'High',
  HU: 'Very high',
  HH: 'Critically high',
  '>': 'Very high',
  L: 'Low',
  LU: 'Very low',
  LL: 'Critically low',
  '<': 'Very low',
  A: 'Abnormal',
  AA: 'Critically abnormal',
  HIGH: 'High',
  LOW: 'Low',
  ABNORMAL: 'Abnormal',
};

function flagOf(obs: Observation): string | undefined {
  for (const concept of obs.interpretation ?? []) {
    for (const code of [...(concept.coding ?? []).map((c) => c.code), concept.text]) {
      const flag = FLAGS[code?.trim().toUpperCase() ?? ''];
      if (flag) {
        return flag;
      }
    }
  }
  return undefined;
}

const unitText = (q: Quantity | undefined) => (q?.unit ?? q?.code ?? '').trim();
const words = (...parts: (string | number | undefined)[]) =>
  parts.filter((p) => p !== undefined && p !== '').join(' ');

function rangeOf(obs: Observation): string | undefined {
  const ranges = obs.referenceRange ?? [];
  // A lab can send several (e.g. a treatment target); the one without a type is the normal one.
  const range =
    ranges.find((r) => !r.type || r.type.coding?.some((c) => c.code === 'normal')) ?? ranges[0];
  if (!range) {
    return undefined;
  }
  if (range.text?.trim()) {
    return range.text.trim();
  }
  const low = range.low?.value;
  const high = range.high?.value;
  const unit = unitText(range.low) || unitText(range.high);
  if (low !== undefined && high !== undefined) {
    return words(`${String(low)}–${String(high)}`, unit);
  }
  if (low !== undefined) {
    return `${words(low, unit)} or more`;
  }
  return high === undefined ? undefined : `${words(high, unit)} or less`;
}

const quantity = (q: Quantity | undefined) =>
  q?.value === undefined ? undefined : words(q.comparator, q.value, unitText(q));

function valueText(v: Observation | ObservationComponent): string | undefined {
  if (v.valueBoolean !== undefined) {
    return v.valueBoolean ? 'Yes' : 'No';
  }
  if (v.valueRange) {
    return words(quantity(v.valueRange.low), '–', quantity(v.valueRange.high));
  }
  if (v.valueRatio) {
    return words(quantity(v.valueRatio.numerator), ':', quantity(v.valueRatio.denominator));
  }
  const text =
    quantity(v.valueQuantity) ??
    v.valueString?.trim() ??
    conceptName(v.valueCodeableConcept) ??
    v.valueInteger?.toString() ??
    v.valueDateTime ??
    v.valueTime;
  if (text) {
    return text;
  }
  return v.dataAbsentReason ? 'No result given' : undefined;
}

function numberOf(obs: Observation): LabResult['number'] {
  const q = obs.valueQuantity;
  const value = q ? q.value : obs.valueInteger;
  // "Less than 5" isn't 5.
  if (value === undefined || q?.comparator) {
    return undefined;
  }
  const decimals = /\.(\d+)$/.exec(String(value))?.[1]?.length ?? 0;
  return { value, unit: unitText(q), decimals: Math.min(decimals, 4) };
}

/** The same test on another day: its LOINC code if it has one, else another code, else its name. */
function testKey(code: CodeableConcept): string {
  const codings = (code.coding ?? []).filter((c) => c.code);
  const coding = codings.find((c) => c.system === CodeSystems.loinc) ?? codings[0];
  return coding
    ? `${coding.system ?? ''}|${coding.code ?? ''}`
    : (conceptName(code)?.trim().toLowerCase() ?? '');
}

/** The status of a result the lab changed after calling it final. */
export const CORRECTED = 'Corrected';

function statusOf(obs: Observation): string | undefined {
  switch (obs.status) {
    case 'registered':
    case 'preliminary':
      return 'Not final yet';
    case 'amended':
    case 'corrected':
      return CORRECTED;
    default:
      return undefined;
  }
}

/** A blood type the family typed in: it is on the Summary, and isn't a lab result. */
const isTypedBloodType = (obs: Observation) =>
  obs.code.coding?.some((c) => c.code === BLOOD_TYPE_CODE.code) === true &&
  parseSourceUri(obs.meta?.source ?? '')?.plugin === 'manual';

/** Undefined for anything that isn't a result to show: a mistake, a hidden one, or an empty one. */
export function labResult(obs: Observation): LabResult | undefined {
  if (isMistake(obs) || obs.status === 'cancelled' || isHidden(obs) || isTypedBloodType(obs)) {
    return undefined;
  }
  const parts = (obs.component ?? []).flatMap((c) => {
    const value = valueText(c);
    return value ? [`${conceptName(c.code) ?? 'Result'}: ${value}`] : [];
  });
  const value = [valueText(obs), ...parts].filter(Boolean).join(', ');
  if (!value) {
    return undefined;
  }
  const number = numberOf(obs);
  const measured = obs.valueQuantity?.value !== undefined || obs.valueInteger !== undefined;
  const fullName = obs.code.coding?.find((c) => c.system === CodeSystems.loinc)?.display;
  const flag = flagOf(obs);
  const range = rangeOf(obs);
  const status = statusOf(obs);
  const note = (obs.note ?? [])
    .map((n) => n.text)
    .filter(Boolean)
    .join('\n');
  const date = obs.effectiveDateTime ?? obs.effectivePeriod?.start ?? obs.issued;
  const source = describeSource(obs.meta?.source);
  return {
    id: obs.id ?? '',
    test: testKey(obs.code),
    name: conceptName(obs.code) ?? 'Lab test',
    value,
    ...(number ? { number } : {}),
    ...(measured ? { measuredIn: unitText(obs.valueQuantity) } : {}),
    ...(fullName ? { fullName } : {}),
    ...(flag ? { flag } : {}),
    ...(range ? { range } : {}),
    ...(status ? { status } : {}),
    ...(note ? { note } : {}),
    ...(date ? { date } : {}),
    ...(source ? { source } : {}),
  };
}

/** What one version of a result said, to compare it with others. */
export function labView(obs: Observation): VersionView {
  const r = labResult(obs);
  const facts: [string, string | undefined][] = [
    ['Result', r?.value],
    ['Flagged by the lab', r?.flag],
    ["Lab's normal range", r?.range],
    ['Status', r?.status],
    ['Date', formatRecordDate(r?.date)],
    ['Notes', r?.note],
  ];
  return { facts: facts.flatMap(([label, value]) => (value ? [{ label, value }] : [])) };
}

const time = (date: string | undefined) => (date ? Date.parse(date) || 0 : 0);

export const reportDate = (r: DiagnosticReport) =>
  r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.issued;

/** Who a report is from: the lab, clinic or doctor it names. */
export function reportFrom(report: DiagnosticReport): string[] {
  const names = (report.performer ?? []).map((p) => p.display?.trim() ?? '').filter(Boolean);
  return [...new Set(names)];
}

export const isListedReport = (r: DiagnosticReport) =>
  !isMistake(r) && r.status !== 'cancelled' && !isHidden(r);

/** One report with its results, in the lab's own order. */
export function reportPanel(
  report: DiagnosticReport,
  observations: ReadonlyMap<string, Observation>,
): LabPanel {
  const results = (report.result ?? []).flatMap((ref) => {
    const obs = observations.get(ref.reference ?? '');
    const result = obs && labResult(obs);
    return result ? [result] : [];
  });
  const date = reportDate(report) ?? results[0]?.date;
  const conclusion = report.conclusion?.trim();
  return {
    id: report.id ?? '',
    title: conceptName(report.code) ?? 'Lab report',
    from: reportFrom(report),
    results,
    ...(date ? { date } : {}),
    ...(conclusion ? { conclusion } : {}),
  };
}

/** Observations by the reference a report uses for them. */
export const byReference = (observations: readonly Observation[]) =>
  new Map(observations.map((o) => [`Observation/${o.id ?? ''}`, o]));

/** Results no report mentions, one group for each day, newest first. */
export function looseResults(
  reports: readonly DiagnosticReport[],
  observations: readonly Observation[],
): LabPanel[] {
  const inReport = new Set(reports.flatMap((r) => (r.result ?? []).map((ref) => ref.reference)));
  const days = new Map<string, LabResult[]>();
  for (const obs of observations) {
    const result = inReport.has(`Observation/${obs.id ?? ''}`) ? undefined : labResult(obs);
    if (result) {
      const day = result.date?.slice(0, 10) ?? '';
      days.set(day, [...(days.get(day) ?? []), result]);
    }
  }
  return [...days]
    .map(([day, results]) => {
      const first = results[0];
      return {
        id: `day-${day}`,
        title: results.length === 1 && first ? first.name : 'Lab results',
        from: [],
        results,
        ...(first?.date ? { date: first.date } : {}),
      };
    })
    .sort((a, b) => time(b.date) - time(a.date));
}

/** One test measured in numbers, such as glucose, with all its results from every report. */
export interface LabTest {
  id: string;
  name: string;
  /** Only when another test here has the same name: what sets this one apart. */
  fullName?: string;
  /** Newest first. */
  results: LabResult[];
}

const lower = (text: string) => text.trim().toLowerCase();
const isLoinc = (test: string) => test.startsWith(`${CodeSystems.loinc}|`);

/**
 * The tests measured in numbers, by name. Results belong together when they have the same LOINC
 * code. One without a LOINC code joins a test with the same name and unit, if there is only one:
 * glucose in blood and in urine can share a name, and must never share a chart.
 */
export function labTests(observations: readonly Observation[]): LabTest[] {
  const groups = new Map<string, LabResult[]>();
  const without: LabResult[] = [];
  for (const result of observations.flatMap((o) => labResult(o) ?? [])) {
    if (isLoinc(result.test)) {
      groups.set(result.test, [...(groups.get(result.test) ?? []), result]);
    } else {
      without.push(result);
    }
  }
  const coded = [...groups];
  for (const result of without) {
    const same = coded.filter(([, results]) =>
      results.some(
        (r) =>
          r.measuredIn !== undefined &&
          result.measuredIn !== undefined &&
          lower(r.name) === lower(result.name) &&
          lower(r.measuredIn) === lower(result.measuredIn),
      ),
    );
    const key = same.length === 1 && same[0] ? same[0][0] : result.test;
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }

  const tests = [...groups].flatMap(([id, all]): LabTest[] => {
    // Only words, like a pathology report's: nothing to follow over time.
    if (!all.some((r) => r.measuredIn !== undefined)) {
      return [];
    }
    const results = all.sort((a, b) => time(b.date) - time(a.date));
    return [{ id, name: results[0]?.name ?? 'Lab test', results }];
  });
  const names = new Map<string, number>();
  for (const { name } of tests) {
    names.set(lower(name), (names.get(lower(name)) ?? 0) + 1);
  }
  return tests
    .map((test) => {
      const fullName = test.results.find((r) => r.fullName)?.fullName;
      return fullName && fullName !== test.name && (names.get(lower(test.name)) ?? 0) > 1
        ? { ...test, fullName }
        : test;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The tests whose name has every word searched for. */
export function searchTests(tests: readonly LabTest[], query: string): LabTest[] {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tests.filter((t) => {
    // Under any name a lab gave it: "HbA1c" and "Hemoglobin A1c" can be one test.
    const names = t.results
      .flatMap((r) => [r.name, r.fullName ?? ''])
      .join(' ')
      .toLowerCase();
    return wanted.every((w) => names.includes(w));
  });
}

export interface LabChart {
  unit: string;
  decimals: number;
  /** Oldest first. */
  points: { id: string; time: number; value: number }[];
  /** How many of the test's results the chart leaves out: words, "less than" or another unit. */
  leftOut: number;
}

/** A day without a time is that day here, not midnight in London, or the chart would say the day before. */
const chartTime = (date: string | undefined) =>
  date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T12:00`) : time(date);

/** What to draw: the numbers in the newest number's unit. Undefined under two. */
export function labChart(history: readonly LabResult[]): LabChart | undefined {
  const numbers = history.flatMap((r) =>
    r.number && chartTime(r.date) > 0 ? [{ id: r.id, time: chartTime(r.date), ...r.number }] : [],
  );
  const unit = numbers[0]?.unit ?? '';
  const points = numbers.filter((n) => n.unit.toLowerCase() === unit.toLowerCase());
  if (points.length < 2) {
    return undefined;
  }
  return {
    unit,
    decimals: Math.max(...points.map((p) => p.decimals)),
    points: points.map((p) => ({ id: p.id, time: p.time, value: p.value })).reverse(),
    leftOut: history.length - points.length,
  };
}

/** "12 results, 2 flagged by the lab" */
export function countText(results: readonly LabResult[]): string {
  const flagged = results.filter((r) => r.flag).length;
  const count = `${String(results.length)} ${results.length === 1 ? 'result' : 'results'}`;
  return flagged > 0 ? `${count}, ${String(flagged)} flagged by the lab` : count;
}
