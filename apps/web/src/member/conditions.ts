import { isHidden, type SavedVisit } from '@boshi/forms';
import type { Condition } from '@medplum/fhirtypes';
import {
  conceptName,
  conditionItem,
  isFamilyEntered,
  isMistake,
  type RecordItem,
} from './records.ts';

/*
 * What counts as a medical condition. Portals send everything a visit was billed or noted for as a
 * FHIR Condition: "Annual physical exam", "Screening for lipid disorders", "Cough". The Summary's
 * Conditions are only for illnesses and the like, so the rest is shown with its visit instead.
 *
 * It goes by the ICD code, which says so exactly, and by the name only when there is no such code.
 * When in doubt it is a condition: one too many is a nuisance, a missing one could matter.
 */

const ICD_10 = /\/icd-10(-cm)?$|2\.16\.840\.1\.113883\.6\.90$/;
const ICD_9 = /\/icd-9(-cm)?$|2\.16\.840\.1\.113883\.6\.103$/;

/** Noted at one visit, and not kept on the doctor's list of ongoing problems. */
export function isVisitDiagnosis(condition: Condition): boolean {
  const categories = (condition.category ?? []).flatMap((c) => c.coding ?? []).map((c) => c.code);
  return (
    categories.includes('encounter-diagnosis') &&
    !categories.includes('problem-list-item') &&
    !categories.includes('health-concern')
  );
}

/**
 * ICD-10-CM's Z codes that say something lasting about a person, not why they came in: genetic
 * risk (Z14, Z15), carrying an infection (Z22), and past illnesses, missing organs, transplants
 * and implants (Z85 to Z99).
 */
const LASTING_Z = /^Z(14|15|22|8[5-9]|9\d)/;

/** Whether an ICD-10-CM code is for an illness, an injury or the like. */
function isIllness10(code: string, atVisit: boolean): boolean {
  if (code.startsWith('Z')) {
    // Z21 is HIV without symptoms. The rest count only when a doctor keeps them on the list.
    return code.startsWith('Z21') || (!atVisit && LASTING_Z.test(code));
  }
  // How an injury happened, such as a fall.
  if (/^[VWXY]/.test(code)) {
    return false;
  }
  // Symptoms and test findings, except prediabetes (R73.0), unless kept on the list.
  return !atVisit || !code.startsWith('R') || code.startsWith('R73.0');
}

/** The older ICD-9-CM: V codes are mostly reasons for a visit, E codes how an injury happened. */
function isIllness9(code: string, atVisit: boolean): boolean {
  if (code.startsWith('V')) {
    // V08 is HIV without symptoms; V10 to V19 and V42 to V49 are past illnesses and implants.
    return code.startsWith('V08') || (!atVisit && /^V(1\d|4[2-9])/.test(code));
  }
  return !code.startsWith('E');
}

/** Names of exams, screenings and errands. Only used without an ICD code. */
const VISIT_REASONS = [
  /\bphysical exam/i,
  /\b(annual|routine|general|medical|preventive|eye|dental|gyn\w*) (\w+ )?(exam|physical|visit)/i,
  /\bcheck-?up\b/i,
  /\bwell(ness|[- ](child|baby|woman|adult))\b/i,
  /\bscreening\b/i,
  /\bencounter for\b/i,
  /\bfollow-?up\b/i,
  /\b(vaccination|immuni[sz]ation|counsell?ing|health maintenance|medication refill)\b/i,
];

/** "Abnormal cervical cancer screening" is a finding, not a screening. */
const FINDING = /\b(abnormal|positive|adverse|reaction|complication)/i;

/** Whether a record belongs under Conditions. Anything the family typed in does. */
export function isMedicalCondition(condition: Condition): boolean {
  if (isFamilyEntered(condition)) {
    return true;
  }
  const atVisit = isVisitDiagnosis(condition);
  const codes = (system: RegExp) =>
    (condition.code?.coding ?? []).flatMap((c) =>
      c.code && system.test(c.system ?? '') ? [c.code.trim().toUpperCase()] : [],
    );
  const icd10 = codes(ICD_10);
  if (icd10.length > 0) {
    return icd10.some((c) => isIllness10(c, atVisit));
  }
  const icd9 = codes(ICD_9);
  if (icd9.length > 0) {
    return icd9.some((c) => isIllness9(c, atVisit));
  }
  const name = conceptName(condition.code) ?? '';
  return FINDING.test(name) || !VISIT_REASONS.some((reason) => reason.test(name));
}

const isFrom = (condition: Condition, { encounter }: SavedVisit) =>
  !!encounter.id && condition.encounter?.reference === `Encounter/${encounter.id}`;

/** What a portal noted at a visit, conditions and all, each once. */
export const notedAt = (visit: SavedVisit, conditions: readonly Condition[]): string[] => [
  ...new Set(
    conditions
      .filter((c) => !isMistake(c) && !isHidden(c) && isFrom(c, visit))
      .flatMap((c) => conceptName(c.code) ?? []),
  ),
];

/**
 * The entries under Conditions. An exam or screening is listed with its visit; one whose visit
 * isn't here goes under "Hidden and past", so nothing a portal sent is out of reach.
 */
export function conditionItems(
  conditions: readonly Condition[],
  visits: readonly SavedVisit[],
): RecordItem[] {
  return conditions
    .filter((c) => !isMistake(c))
    .flatMap((condition): RecordItem[] => {
      const item: RecordItem = {
        ...conditionItem(condition),
        ...(isHidden(condition) ? { hidden: true } : {}),
      };
      if (isMedicalCondition(condition)) {
        return [item];
      }
      return visits.some((v) => isFrom(condition, v))
        ? []
        : [{ ...item, inactive: true, badges: [{ label: 'Not a condition', tone: 'neutral' }] }];
    });
}
