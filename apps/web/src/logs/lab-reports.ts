import { CodeSystems, DocumentTypes } from '@boshi/fhir-model';
import type {
  CodeableConcept,
  DiagnosticReport,
  DocumentReference,
  Observation,
} from '@medplum/fhirtypes';
import { conceptName } from '../member/records.ts';
import {
  byReference,
  isListedReport,
  reportDate,
  reportFrom,
  reportPanel,
  type LabPanel,
} from './labs.ts';

/** Test reports from a portal or a file, as the Documents tab lists them. */

const LAB_REPORT = '11502-2';
const IMAGING_REPORT = '18748-4';

/** HL7 and LOINC codes for the department a report is from. */
const IMAGING = new Set([
  'RAD',
  'IMG',
  'RUS',
  'CT',
  'NMR',
  'NMS',
  'OUS',
  'VUS',
  'XRC',
  'LP29684-5',
]);
const LAB = new Set(['LAB', 'CH', 'HM', 'MB', 'laboratory']);

function reportType(report: DiagnosticReport): CodeableConcept {
  const said = (report.category ?? []).flatMap((c) => [
    ...(c.coding ?? []).map((coding) => coding.code ?? ''),
    c.text ?? '',
  ]);
  let code: string | undefined;
  if (said.some((s) => IMAGING.has(s) || /imaging|radiology/i.test(s))) {
    code = IMAGING_REPORT;
  } else if (said.some((s) => LAB.has(s) || /^lab/i.test(s))) {
    code = LAB_REPORT;
  }
  const type = DocumentTypes.find((t) => t.code === code);
  return type
    ? {
        coding: [{ system: CodeSystems.loinc, code: type.code, display: type.loincName }],
        text: type.label,
      }
    : { text: 'Test report' };
}

/**
 * A report in the shape the Documents tab lists and opens. Only for showing: it has the report's
 * id, so saving it would be a mistake.
 */
export function reportDocument(report: DiagnosticReport): DocumentReference {
  const date = reportDate(report);
  return {
    resourceType: 'DocumentReference',
    ...(report.id ? { id: report.id } : {}),
    ...(report.meta ? { meta: report.meta } : {}),
    status: 'current',
    type: reportType(report),
    description: conceptName(report.code) ?? 'Test report',
    author: reportFrom(report).map((display) => ({ display })),
    content: (report.presentedForm ?? []).map((attachment) => ({ attachment })),
    ...(date ? { context: { period: { start: date } } } : {}),
  };
}

export interface ReportEntry {
  doc: DocumentReference;
  /** Its results and conclusion, shown when it came without a file. */
  panel: LabPanel;
}

/** The reports there is something to read in: a file, results or a conclusion. */
export function reportEntries(
  reports: readonly DiagnosticReport[],
  observations: readonly Observation[],
): ReportEntry[] {
  const known = byReference(observations);
  return reports.filter(isListedReport).flatMap((report) => {
    const panel = reportPanel(report, known);
    const file = report.presentedForm?.some((a) => a.url ?? a.data);
    return file || panel.results.length > 0 || panel.conclusion
      ? [{ doc: reportDocument(report), panel }]
      : [];
  });
}
