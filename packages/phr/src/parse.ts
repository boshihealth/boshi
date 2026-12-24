import type { Bundle, Patient, Resource } from '@medplum/fhirtypes';

/** One record found in a file, with the `fullUrl` its Bundle entry gave it (if any). */
export interface SourceEntry {
  resource: Resource;
  fullUrl?: string;
  /** How references in the file name it: `fullUrl`, else `Type/id`, else its place in the file. */
  key: string;
}

/** A person found in a file, so the family can say whose records these are. */
export interface SourcePatient {
  key: string;
  name: string;
  birthDate?: string;
  resource: Patient;
}

export interface ParsedFile {
  entries: SourceEntry[];
  patients: SourcePatient[];
  /** The file's own `Bundle.meta.source`, if it gave one: part of what keeps two sources apart. */
  source?: string;
  /** Lines (for NDJSON) that were not FHIR records, so the family can be told. */
  unreadLines: number[];
}

/** A file that can't be read at all; `message` is written for the family. */
export class RecordsFileError extends Error {
  override name = 'RecordsFileError';
}

const isResource = (value: unknown): value is Resource =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { resourceType?: unknown }).resourceType === 'string';

/** "Jane Doe" from a Patient's first name, or "Someone" when it has none. */
export function patientName(patient: Patient): string {
  const name = patient.name?.[0];
  const text = name?.text ?? [...(name?.given ?? []), name?.family].filter(Boolean).join(' ');
  return text.trim() || 'Someone';
}

/**
 * Reads a FHIR file: a Bundle (any type, such as an HL7 PHR export or a portal download), a
 * single resource, a JSON array of resources, or NDJSON (one resource per line, as in a `.phr`
 * file). Lines that are not FHIR are counted, not fatal; a file with no records at all is.
 */
export function parseRecordsFile(text: string): ParsedFile {
  const body = text.trim();
  if (!body.startsWith('{') && !body.startsWith('[')) {
    throw new RecordsFileError(
      "This doesn't look like a FHIR file. Boshi can import .json, .ndjson and .phr files.",
    );
  }
  const unreadLines: number[] = [];
  let found: { resource: Resource; fullUrl?: string }[] = [];
  let source: string | undefined;

  let whole: unknown;
  try {
    whole = JSON.parse(body);
  } catch {
    whole = undefined;
  }
  if (Array.isArray(whole)) {
    found = whole.filter(isResource).map((resource) => ({ resource }));
  } else if (isResource(whole)) {
    if (whole.resourceType === 'Bundle') {
      source = whole.meta?.source;
      found = bundleEntries(whole);
    } else {
      found = [{ resource: whole }];
    }
  } else {
    // NDJSON: one record per line.
    body.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) {
        return;
      }
      try {
        const value: unknown = JSON.parse(line);
        if (isResource(value)) {
          found.push(
            ...(value.resourceType === 'Bundle' ? bundleEntries(value) : [{ resource: value }]),
          );
          return;
        }
      } catch {
        // Counted below.
      }
      unreadLines.push(i + 1);
    });
  }

  found = found.filter(
    ({ resource }) =>
      resource.resourceType !== 'OperationOutcome' && resource.resourceType !== 'Bundle',
  );
  if (found.length === 0) {
    throw new RecordsFileError('This file has no health records in it.');
  }
  const seen = new Set<string>();
  const entries = found.map(({ resource, fullUrl }, i): SourceEntry => {
    let key =
      fullUrl ??
      (resource.id ? `${resource.resourceType}/${resource.id}` : `entry-${String(i + 1)}`);
    if (seen.has(key)) {
      key = `${key}#${String(i + 1)}`;
    }
    seen.add(key);
    return { resource, key, ...(fullUrl ? { fullUrl } : {}) };
  });
  const patients = entries
    .filter((e): e is SourceEntry & { resource: Patient } => e.resource.resourceType === 'Patient')
    .map((e) => ({
      key: e.key,
      name: patientName(e.resource),
      resource: e.resource,
      ...(e.resource.birthDate ? { birthDate: e.resource.birthDate } : {}),
    }));
  return { entries, patients, unreadLines, ...(source ? { source } : {}) };
}

/** A Bundle's records, with nested Bundles (e.g. a document inside a collection) opened once. */
function bundleEntries(bundle: Bundle): { resource: Resource; fullUrl?: string }[] {
  return (bundle.entry ?? []).flatMap((e) => {
    const resource = e.resource;
    if (!resource) {
      return [];
    }
    if (resource.resourceType === 'Bundle') {
      return (resource.entry ?? []).flatMap((inner) =>
        inner.resource && inner.resource.resourceType !== 'Bundle'
          ? [{ resource: inner.resource, ...(inner.fullUrl ? { fullUrl: inner.fullUrl } : {}) }]
          : [],
      );
    }
    return [{ resource, ...(e.fullUrl ? { fullUrl: e.fullUrl } : {}) }];
  });
}
