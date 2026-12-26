import { sourceUri } from '@boshi/fhir-model';
import type { Bundle, DocumentReference, MedicationRequest, Resource } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { medicationItem } from './records.ts';
import {
  changesOf,
  documentView,
  isWholeHistory,
  mergeSnapshots,
  snapshotsOf,
  summaryView,
} from './versions.ts';

const med = (day: number, extra: Partial<MedicationRequest> = {}): MedicationRequest => ({
  resourceType: 'MedicationRequest',
  id: 'med',
  status: 'active',
  intent: 'plan',
  subject: { reference: 'Patient/p' },
  medicationCodeableConcept: { text: 'Cetirizine' },
  dosageInstruction: [{ text: '5 mg daily' }],
  ...extra,
  meta: {
    source: sourceUri('manual'),
    ...extra.meta,
    lastUpdated: `2026-11-0${String(day)}T12:00:00Z`,
  },
});

/** A history as Medplum sends it: newest first. */
const history = <T extends Resource>(...versions: T[]): Bundle<T> => ({
  resourceType: 'Bundle',
  type: 'history',
  entry: [...versions].reverse().map((resource) => ({ resource })),
});

const medView = (m: MedicationRequest) => summaryView(medicationItem(m, new Date('2026-12-26')));

describe('earlier versions', () => {
  it('says what changed, newest first, and skips versions that look the same', () => {
    const versions = history(
      med(1),
      med(2, { dosageInstruction: [{ text: '10 mg daily' }] }),
      // Hidden, then shown again: nothing the details say.
      med(3, {
        dosageInstruction: [{ text: '10 mg daily' }],
        meta: { tag: [{ system: 'x', code: 'hidden' }] },
      }),
      med(4, { dosageInstruction: [{ text: '10 mg daily' }], reasonCode: [{ text: 'Hay fever' }] }),
      med(5, { reasonCode: [{ text: 'Hay fever' }], status: 'on-hold' }),
    );
    const { changes, firstSaved } = changesOf(snapshotsOf(versions), medView);
    expect(changes.map((c) => [c.at.slice(0, 10), c.facts])).toEqual([
      [
        '2026-11-05',
        [
          { label: 'Dose and how to take it', before: '10 mg daily', after: '5 mg daily' },
          { label: 'Status', before: 'Active', after: 'On hold' },
        ],
      ],
      ['2026-11-04', [{ label: 'What it is for', after: 'Hay fever' }]],
      [
        '2026-11-02',
        [{ label: 'Dose and how to take it', before: '5 mg daily', after: '10 mg daily' }],
      ],
    ]);
    expect(firstSaved).toBe('2026-11-01T12:00:00Z');
  });

  it('does not repeat a new end date as a status, and says when a detail was removed', () => {
    const ended = med(2, {
      status: 'stopped',
      dosageInstruction: [{ timing: { repeat: { boundsPeriod: { end: '2026-11-01' } } } }],
    });
    const { changes } = changesOf(snapshotsOf(history(med(1), ended)), medView);
    expect(changes[0]?.facts).toEqual([
      { label: 'End date', after: 'Nov 1, 2026' },
      { label: 'Dose and how to take it', before: '5 mg daily' },
    ]);
  });

  it('has nothing to say about a record saved once, or about a deletion', () => {
    const once = history(med(1));
    once.entry?.unshift({ request: { method: 'DELETE', url: 'MedicationRequest/med' } });
    expect(changesOf(snapshotsOf(once), medView).changes).toEqual([]);
  });

  it('leaves out the first save when older versions were not read', () => {
    const versions = Array.from({ length: 200 }, () => med(1));
    expect(isWholeHistory(history(med(1)))).toBe(true);
    expect(isWholeHistory(history(...versions))).toBe(false);
    expect(changesOf(snapshotsOf(history(med(1))), medView, false)).not.toHaveProperty(
      'firstSaved',
    );
  });

  it('knows a new file from the same file with a newly signed link', () => {
    const doc = (url: string): DocumentReference => ({
      resourceType: 'DocumentReference',
      status: 'current',
      description: 'Visit note',
      content: [{ attachment: { url, contentType: 'text/html' } }],
    });
    const at = (day: number) => `2026-11-0${String(day)}T12:00:00Z`;
    const { changes } = changesOf(
      [
        { at: at(1), value: doc('https://b.example/storage/one/1?Expires=1') },
        { at: at(2), value: doc('https://b.example/storage/one/1?Expires=2') },
        { at: at(3), value: doc('https://b.example/storage/two/1?Expires=2') },
      ],
      documentView,
    );
    expect(changes.map((c) => [c.at, c.facts, c.fileChanged])).toEqual([[at(3), [], true]]);
  });

  it('joins records saved together into one timeline', () => {
    const saved = (id: string, at: string): { at: string; value: Resource } => ({
      at,
      value: { resourceType: 'Patient', id },
    });
    const merged = mergeSnapshots([
      [saved('visit-1', '2026-11-01T12:00:00.000Z'), saved('visit-2', '2026-11-05T12:00:00.010Z')],
      [saved('cleaning', '2026-11-01T12:00:00.040Z')],
      [saved('filling', '2026-11-05T12:00:00.050Z')],
    ]);
    expect(merged.map((s) => [s.at, s.value.map((r) => r.id)])).toEqual([
      ['2026-11-01T12:00:00.040Z', ['visit-1', 'cleaning']],
      ['2026-11-05T12:00:00.050Z', ['visit-2', 'cleaning', 'filling']],
    ]);
  });
});
