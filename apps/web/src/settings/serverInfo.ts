import type { MedplumClient } from '@medplum/core';
import type { CapabilityStatement } from '@medplum/fhirtypes';
import packageJson from '../../../../package.json' with { type: 'json' };

/** Boshi's version, from the root package.json: also the release's tag, and what the server reports. */
export const BOSHI_WEB_VERSION: string = packageJson.version;

/**
 * The Medplum server's version, e.g. "5.3.1", from its FHIR capability statement.
 * (Medplum's /healthcheck also has it, but browsers may not read that from another origin.)
 * Returns undefined if the server does not say.
 */
export async function getMedplumVersion(medplum: MedplumClient): Promise<string | undefined> {
  const statement = await medplum.get<CapabilityStatement>(medplum.fhirUrl('metadata'), {
    cache: 'no-cache',
  });
  return formatServerVersion(statement.software?.version);
}

/** "5.3.1-87a80a0" (version and build) → "5.3.1". */
export function formatServerVersion(version: string | undefined): string | undefined {
  const number = version?.split('-')[0];
  return number === '' ? undefined : number;
}
