import { BLOOD_TYPE_CODE, sourceUri } from '@boshi/fhir-model';
import type { DiagnosticReport, Observation } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { reportEntries } from './lab-reports.ts';
import { countText, labChart, labPanels, labResult, searchPanels, testHistory } from './labs.ts';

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

describe('labPanels', () => {
  it('groups by report, newest first, and by day when there is no report', () => {
    const panels = labPanels(
      [
        report('old', ['a'], { effectiveDateTime: '2020-01-01' }),
        report('new', ['b', 'gone']),
        report('no results', []),
      ],
      [
        lab('a', { effectiveDateTime: '2020-01-01' }),
        lab('b'),
        lab('c', { effectiveDateTime: '2022-05-01', code: { text: 'Iron' } }),
        lab('d', { effectiveDateTime: '2023-05-01', code: { text: 'Zinc' } }),
        lab('e', { effectiveDateTime: '2023-05-01', code: { text: 'Copper' } }),
      ],
    );
    expect(panels.map((p) => [p.title, p.results.length])).toEqual([
      ['Diabetes check', 1],
      ['Lab results', 2],
      ['Iron', 1],
      ['Diabetes check', 1],
    ]);
  });

  it('searches titles and tests', () => {
    const panels = labPanels(
      [report('r', ['a', 'b'])],
      [lab('a'), lab('b', { code: { text: 'Glucose' } })],
    );
    expect(searchPanels(panels, 'diabetes')[0]?.results).toHaveLength(2);
    expect(searchPanels(panels, 'GLUC')[0]?.results.map((r) => r.name)).toEqual(['Glucose']);
    expect(searchPanels(panels, 'iron')).toEqual([]);
  });

  it('counts results and what the lab flagged', () => {
    const [panel] = labPanels([], [lab('a'), lab('b', { interpretation: [{ text: 'High' }] })]);
    expect(countText(panel?.results ?? [])).toBe('2 results, 1 flagged by the lab');
  });
});

describe('a test over time', () => {
  const history = (...results: Observation[]) =>
    testHistory(labPanels([], results), 'http://loinc.org|4548-4');

  it('matches the same code under another name, newest first', () => {
    const found = history(
      lab('a', { effectiveDateTime: '2020-01-01' }),
      lab('b', {
        code: { coding: [{ system: 'http://loinc.org', code: '4548-4' }], text: 'HbA1c' },
      }),
      lab('c', { code: { text: 'Glucose' } }),
    );
    expect(found.map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('counts a result in two reports once', () => {
    const panels = labPanels([report('x', ['a']), report('y', ['a'])], [lab('a')]);
    expect(testHistory(panels, 'http://loinc.org|4548-4')).toHaveLength(1);
  });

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
});
