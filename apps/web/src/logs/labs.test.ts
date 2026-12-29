import { BLOOD_TYPE_CODE, sourceUri } from '@boshi/fhir-model';
import type { DiagnosticReport, Observation } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { reportEntries } from './lab-reports.ts';
import { countText, labChart, labResult, labTests, searchTests } from './labs.ts';

const lab = (id: string, extra: Partial<Observation> = {}): Observation => ({
  resourceType: 'Observation',
  id,
  status: 'final',
  code: { coding: [{ system: 'http://loinc.org', code: '4548-4' }], text: 'Hemoglobin A1c' },
  effectiveDateTime: '2025-03-14T09:00:00Z',
  valueQuantity: { value: 5.4, unit: '%' },
  ...extra,
});

const report = (id: string, results: string[], extra: Partial<DiagnosticReport> = {}) =>
  ({
    resourceType: 'DiagnosticReport',
    id,
    status: 'final',
    code: { text: 'Diabetes check' },
    category: [{ coding: [{ code: 'LAB' }] }],
    effectiveDateTime: '2025-03-14T09:00:00Z',
    result: results.map((r) => ({ reference: `Observation/${r}` })),
    ...extra,
  }) satisfies DiagnosticReport;

describe('labResult', () => {
  it("shows the value with the lab's own range and flag", () => {
    const result = labResult(
      lab('a', {
        valueQuantity: { value: 6.1, unit: '%' },
        referenceRange: [{ low: { value: 4, unit: '%' }, high: { value: 5.6, unit: '%' } }],
        interpretation: [{ coding: [{ code: 'H' }] }],
      }),
    );
    expect(result).toMatchObject({ value: '6.1 %', range: '4–5.6 %', flag: 'High' });
  });

  it('never works out a flag the lab did not give', () => {
    const outside = lab('a', {
      valueQuantity: { value: 9, unit: '%' },
      referenceRange: [{ high: { value: 5.6, unit: '%' } }],
    });
    expect(labResult(outside)?.flag).toBeUndefined();
    expect(labResult(outside)?.range).toBe('5.6 % or less');
    for (const code of ['N', 'POS', 'NEG', 'something new']) {
      expect(
        labResult({ ...outside, interpretation: [{ coding: [{ code }] }] })?.flag,
      ).toBeUndefined();
    }
  });

  it('reads flags sent as words, and a range sent as text', () => {
    const result = labResult(
      lab('a', { interpretation: [{ text: 'Low' }], referenceRange: [{ text: 'See note' }] }),
    );
    expect(result).toMatchObject({ flag: 'Low', range: 'See note' });
  });

  it('picks the normal range over a treatment target', () => {
    const result = labResult(
      lab('a', {
        referenceRange: [
          { text: 'Target 7', type: { coding: [{ code: 'treatment' }] } },
          { text: '4 to 5.6' },
        ],
      }),
    );
    expect(result?.range).toBe('4 to 5.6');
  });

  it.each<[string, Partial<Observation>, string]>([
    [
      'less than',
      { valueQuantity: { comparator: '<', value: 0.01, unit: 'ng/mL' } },
      '< 0.01 ng/mL',
    ],
    ['words', { valueString: 'Negative' }, 'Negative'],
    ['a code', { valueCodeableConcept: { text: 'Detected' } }, 'Detected'],
    ['a zero', { valueQuantity: { value: 0, unit: 'cells' } }, '0 cells'],
    ['a ratio', { valueRatio: { numerator: { value: 1 }, denominator: { value: 40 } } }, '1 : 40'],
    ['nothing given', { dataAbsentReason: { text: 'Unknown' } }, 'No result given'],
    ['parts', { component: [{ code: { text: 'Color' }, valueString: 'Yellow' }] }, 'Color: Yellow'],
  ])('shows %s', (_what, value, expected) => {
    const obs = lab('a');
    delete obs.valueQuantity;
    expect(labResult({ ...obs, ...value })?.value).toBe(expected);
  });

  it('leaves out mistakes, empty results and a blood type the family typed in', () => {
    const empty = lab('a');
    delete empty.valueQuantity;
    expect(labResult(empty)).toBeUndefined();
    expect(labResult(lab('a', { status: 'entered-in-error' }))).toBeUndefined();
    const bloodType = lab('a', { code: { coding: [BLOOD_TYPE_CODE] }, valueString: 'O+' });
    expect(labResult({ ...bloodType, meta: { source: sourceUri('manual') } })).toBeUndefined();
    expect(labResult({ ...bloodType, meta: { source: sourceUri('epic') } })).toBeDefined();
  });

  it('says when a result is not final or was corrected', () => {
    expect(labResult(lab('a', { status: 'preliminary' }))?.status).toBe('Not final yet');
    expect(labResult(lab('a', { status: 'corrected' }))?.status).toBe('Corrected');
  });
});

it('counts results and what the lab flagged', () => {
  const results = [lab('a'), lab('b', { interpretation: [{ text: 'High' }] })];
  expect(countText(results.flatMap((o) => labResult(o) ?? []))).toBe(
    '2 results, 1 flagged by the lab',
  );
});

describe('labTests', () => {
  const loinc = (code: string, text: string, display?: string) => ({
    code: {
      coding: [{ system: 'http://loinc.org', code, ...(display ? { display } : {}) }],
      text,
    },
  });
  const words = (id: string, text: string) => {
    const obs = lab(id, { code: { text }, valueString: 'See the pathologist’s report.' });
    delete obs.valueQuantity;
    return obs;
  };
  const summary = (...results: Observation[]) =>
    labTests(results).map((t) => [t.name, t.results.map((r) => r.id)]);

  it('has one entry for each test, from every report, by name', () => {
    expect(
      summary(
        lab('ldl', loinc('13457-7', 'LDL')),
        lab('old', { ...loinc('2345-7', 'Glucose'), effectiveDateTime: '2020-01-01' }),
        lab('new', loinc('2345-7', 'Glucose, serum')),
      ),
    ).toEqual([
      ['Glucose, serum', ['new', 'old']],
      ['LDL', ['ldl']],
    ]);
  });

  it('leaves out what is only words, such as a pathology report', () => {
    expect(summary(words('p', 'Surgical pathology'), lab('a'))).toEqual([
      ['Hemoglobin A1c', ['a']],
    ]);
  });

  it('keeps "less than" and words among the results of a test with numbers', () => {
    const less = lab('less', {
      valueQuantity: { value: 4, unit: '%', comparator: '<' },
      effectiveDateTime: '2020-01-01',
    });
    expect(summary(less)).toEqual([['Hemoglobin A1c', ['less']]]);
    const spoiled = lab('spoiled', { valueString: 'Sample spoiled' });
    delete spoiled.valueQuantity;
    expect(summary(less, spoiled)).toEqual([['Hemoglobin A1c', ['spoiled', 'less']]]);
  });

  it('joins a result without a LOINC code only when it is clear which test it is', () => {
    const blood = lab('blood', loinc('2345-7', 'Glucose', 'Glucose in blood'));
    const urine = lab('urine', loinc('5792-7', 'Glucose', 'Glucose in urine'));
    const plain = lab('plain', { code: { text: 'glucose' }, effectiveDateTime: '2020-01-01' });
    expect(summary(blood, plain)).toEqual([['Glucose', ['blood', 'plain']]]);
    const other = lab('other', {
      code: { text: 'Glucose' },
      valueQuantity: { value: 5, unit: 'x' },
    });
    expect(summary(blood, other)).toHaveLength(2);
    // Either of two: on its own, and the two are told apart by their full names.
    const tests = labTests([blood, urine, plain]);
    expect(tests).toHaveLength(3);
    expect(tests.map((t) => t.fullName).sort()).toEqual([
      'Glucose in blood',
      'Glucose in urine',
      undefined,
    ]);
  });

  it('finds a test under any name it was given', () => {
    const tests = labTests([
      lab('a', { effectiveDateTime: '2020-01-01' }),
      lab('b', loinc('4548-4', 'HbA1c')),
      lab('c', loinc('2345-7', 'Glucose')),
    ]);
    expect(searchTests(tests, 'a1c HEMO').map((t) => t.name)).toEqual(['HbA1c']);
    expect(searchTests(tests, 'iron')).toEqual([]);
    expect(searchTests(tests, '')).toHaveLength(2);
  });
});

describe('labChart', () => {
  const history = (...results: Observation[]) => labTests(results)[0]?.results ?? [];

  it('charts exact numbers in the newest unit, oldest first', () => {
    const chart = labChart(
      history(
        lab('new', { valueQuantity: { value: 5.45, unit: '%' } }),
        lab('old', { effectiveDateTime: '2021-01-01' }),
        lab('other', {
          effectiveDateTime: '2020-01-01',
          valueQuantity: { value: 36, unit: 'mmol/mol' },
        }),
        lab('less', {
          effectiveDateTime: '2019-01-01',
          valueQuantity: { value: 4, unit: '%', comparator: '<' },
        }),
      ),
    );
    expect(chart?.points.map((p) => p.id)).toEqual(['old', 'new']);
    expect(chart).toMatchObject({ unit: '%', decimals: 2, leftOut: 2 });
    // A day without a time stays that day wherever this runs.
    expect(new Date(chart?.points[0]?.time ?? 0).getDate()).toBe(1);
  });

  it('has no chart for a single number', () => {
    expect(labChart(history(lab('a')))).toBeUndefined();
  });
});

describe('reportEntries', () => {
  it('lists reports with something to read, by kind', () => {
    const file = { presentedForm: [{ url: 'Binary/1', contentType: 'text/html' }] };
    const entries = reportEntries(
      [
        report('lab', ['a']),
        report('scan', [], { category: [{ text: 'Imaging' }], ...file }),
        report('heart', [], { category: [{ text: 'Cardiology' }], conclusion: 'Fine' }),
        report('empty', []),
        report('mistake', ['a'], { status: 'entered-in-error' }),
      ],
      [lab('a')],
    );
    expect(entries.map((e) => [e.doc.id, e.doc.type?.text])).toEqual([
      ['lab', 'Lab report'],
      ['scan', 'Imaging report'],
      ['heart', 'Test report'],
    ]);
  });

  it('lists results in words that came without a report, by day', () => {
    const swab = lab('swab', { code: { text: 'Strep test' }, valueString: 'Negative' });
    delete swab.valueQuantity;
    const [entry, ...rest] = reportEntries(
      [],
      [swab, lab('a', { effectiveDateTime: '2020-01-01' })],
    );
    // The number is only on Labs & Logs.
    expect(rest).toEqual([]);
    expect(entry?.doc).toMatchObject({ id: 'day-2025-03-14', description: 'Strep test' });
    expect(entry?.panel.results.map((r) => r.value)).toEqual(['Negative']);
    expect(reportEntries([report('r', ['swab'])], [swab]).map((e) => e.doc.id)).toEqual(['r']);
  });
});
