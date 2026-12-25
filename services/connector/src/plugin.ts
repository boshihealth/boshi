import type { Resource } from '@medplum/fhirtypes';
import type { PortalReader } from './portal-reader.ts';

/** A kind of record that didn't fully come in, and why. */
export interface SyncProblem {
  /** The FHIR record type, e.g. "Observation". */
  type: string;
  /**
   * - not-available: the portal doesn't offer it, or didn't allow it.
   * - failed: the portal had a problem; the next try may get it.
   * - not-saved: the health record server refused a record.
   * - file-missing: a document's file couldn't be fetched; the next try looks again.
   */
  reason: 'not-available' | 'failed' | 'not-saved' | 'file-missing';
}

export interface FetchedRecords {
  records: Resource[];
  problems: SyncProblem[];
  /** The portal's sign-in ended part-way; `records` holds what came before that. */
  signInEnded: boolean;
}

/**
 * One kind of portal. A plugin only reads from the portal and returns what it found. It never gets
 * a Medplum login: the connector checks each record against `creates`, and that it is about the
 * connected member, and saves it itself (ADR-022, ADR-023).
 */
export interface ConnectorPlugin {
  /** Used in each record's `meta.source` and source ID, so it must never change. */
  id: string;
  /** The record types it may add. Anything else it returns is left out. */
  creates: readonly string[];
  /** Reads everything the portal has about one person. */
  fetchRecords(portal: PortalReader, patientId: string): Promise<FetchedRecords>;
}
