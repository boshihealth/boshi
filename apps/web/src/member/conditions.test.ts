import { HIDDEN_TAG, sourceUri } from '@boshi/fhir-model';
import type { Condition } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { conditionItems, isMedicalCondition, notedAt } from './conditions.ts';

const EPIC = sourceUri('epic', 'https://epic.test/R4');
const ICD_10 = 'http://hl7.org/fhir/sid/icd-10-cm';
const ICD_9 = 'http://hl7.org/fhir/sid/icd-9-cm';

type Category = 'encounter-diagnosis' | 'problem-list-item' | 'health-concern';

const condition = (
  text: string,
  category?: Category,
  code?: [system: string, code: string],
  extra: Partial<Condition> = {},
): Condition => ({
  resourceType: 'Condition',
  id: text,
  meta: { source: EPIC },
  subject: { reference: 'Patient/jane' },
  ...(category ? { category: [{ coding: [{ code: category }] }] } : {}),
  code: { text, ...(code ? { coding: [{ system: code[0], code: code[1] }] } : {}) },
  ...extra,
});

describe('isMedicalCondition', () => {
  it.each<[string, Category, [string, string], boolean]>([
    ['Annual physical exam', 'encounter-diagnosis', [ICD_10, 'Z00.00'], false],
    ['Annual physical exam', 'problem-list-item', [ICD_10, 'Z00.00'], false],
    ['Colon cancer', 'encounter-diagnosis', [ICD_10, 'Z12.11'], false],
    ['Flu shot', 'encounter-diagnosis', [ICD_10, 'Z23'], false],
    ['Cough', 'encounter-diagnosis', [ICD_10, 'R05.9'], false],
    ['Fall on stairs', 'encounter-diagnosis', [ICD_10, 'W10.9XXA'], false],
    ['Asthma', 'encounter-diagnosis', [ICD_10, 'J45.909'], true],
    ['Prediabetes', 'encounter-diagnosis', [ICD_10, 'R73.03'], true],
    ['HIV without symptoms', 'encounter-diagnosis', [ICD_10, 'Z21'], true],
    ['Chronic cough', 'problem-list-item', [ICD_10, 'R05.3'], true],
    ['Heart transplant', 'problem-list-item', [ICD_10, 'Z94.1'], true],
    ['Routine infant check', 'encounter-diagnosis', [ICD_9, 'V20.2'], false],
    ['Asthma', 'encounter-diagnosis', [ICD_9, '493.90'], true],
    // The code decides, whatever the name.
    ['Asthma follow-up', 'encounter-diagnosis', [ICD_10, 'J45.909'], true],
  ])('%s as %s with %j: %s', (text, category, code, expected) => {
    expect(isMedicalCondition(condition(text, category, code))).toBe(expected);
  });

  it.each([
    ['Annual physical exam', false],
    ['Routine general medical examination', false],
    ['Screening for lipid disorders', false],
    ['Encounter for immunization', false],
    ['Well child check', false],
    ['Abnormal cervical cancer screening', true],
    ['Eczema', true],
    ['Exercise-induced asthma', true],
  ])('goes by the name without an ICD code: %s', (text, expected) => {
    expect(isMedicalCondition(condition(text, 'encounter-diagnosis'))).toBe(expected);
  });

  it('keeps an illness that also has a visit code', () => {
    const both = condition('Diabetes check', 'encounter-diagnosis');
    both.code = {
      coding: [
        { system: ICD_10, code: 'Z09' },
        { system: ICD_10, code: 'E11.9' },
      ],
    };
    expect(isMedicalCondition(both)).toBe(true);
  });

  it('keeps anything the family typed in', () => {
    const typed = condition('Annual physical exam');
    expect(isMedicalCondition({ ...typed, meta: { source: sourceUri('manual') } })).toBe(true);
  });
});

describe('conditionItems', () => {
  const visit = {
    encounter: {
      resourceType: 'Encounter' as const,
      id: 'v1',
      status: 'finished' as const,
      class: { code: 'AMB' },
    },
    procedures: [],
  };
  const at = (id: string) => ({ encounter: { reference: `Encounter/${id}` } });
  const all = [
    condition('Asthma', 'encounter-diagnosis', [ICD_10, 'J45.909'], at('v1')),
    condition('Annual physical exam', 'encounter-diagnosis', [ICD_10, 'Z00.00'], at('v1')),
    condition('Vision screening', 'encounter-diagnosis', [ICD_10, 'Z01.00'], at('gone')),
    condition('Secret', 'encounter-diagnosis', [ICD_10, 'J45.909'], {
      ...at('v1'),
      meta: { source: EPIC, tag: [HIDDEN_TAG] },
    }),
  ];

  it('lists a visit reason with its visit, or folded away without one', () => {
    const items = conditionItems(all, [visit]);
    expect(items.map((i) => [i.title, i.inactive ?? false, i.hidden ?? false])).toEqual([
      ['Asthma', false, false],
      ['Vision screening', true, false],
      ['Secret', false, true],
    ]);
    expect(items[1]?.badges?.[0]?.label).toBe('Not a condition');
    expect(notedAt(visit, all)).toEqual(['Asthma', 'Annual physical exam']);
  });
});
