/** Epic's public sandbox, which holds only made-up patients. */
export const EPIC_SANDBOX_FHIR_URL = 'https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4';

/** Settings, all from the environment (see deploy/compose.yaml). Nothing secret has a default. */
export interface Config {
  /** Medplum's API, as this service reaches it (inside Docker: http://medplum-server:8103/). */
  medplumUrl: string;
  /**
   * The address families open Boshi's web app at. The address Epic sends people back to is built
   * from this, never from the request's Host header.
   */
  webOrigin: string;
  /** Boshi's client ID at Epic (not a secret). Missing until the installer registers the app. */
  epicClientId: string | undefined;
  epicFhirUrl: string;
  /** Encrypts the portal tokens on disk. Missing until the installer runs the settings script. */
  key: Buffer | undefined;
  dataDir: string;
  host: string;
  port: number;
}

export class ConfigError extends Error {}

export function readConfig(env: Record<string, string | undefined>): Config {
  const optional = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value === '' ? undefined : value;
  };
  const required = (name: string): string => {
    const value = optional(name);
    if (!value) {
      throw new ConfigError(`Set ${name}.`);
    }
    return value;
  };
  const port = Number(optional('BOSHI_CONNECTOR_PORT') ?? '8106');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('BOSHI_CONNECTOR_PORT must be a port number.');
  }
  const medplumUrl = parseUrl(
    'BOSHI_CONNECTOR_MEDPLUM_URL',
    required('BOSHI_CONNECTOR_MEDPLUM_URL'),
  ).href;
  const epicFhirUrl = parseUrl(
    'BOSHI_EPIC_FHIR_URL',
    optional('BOSHI_EPIC_FHIR_URL') ?? EPIC_SANDBOX_FHIR_URL,
  );
  if (epicFhirUrl.protocol !== 'https:') {
    throw new ConfigError('BOSHI_EPIC_FHIR_URL must start with https://.');
  }
  const key = optional('BOSHI_CONNECTOR_KEY');
  if (key && !/^[0-9a-f]{64}$/i.test(key)) {
    throw new ConfigError(
      'BOSHI_CONNECTOR_KEY must be 64 hex characters. deploy/scripts/add-connector-settings.sh makes one.',
    );
  }
  return {
    medplumUrl: medplumUrl.endsWith('/') ? medplumUrl : `${medplumUrl}/`,
    webOrigin: parseUrl('BOSHI_CONNECTOR_WEB_ORIGIN', required('BOSHI_CONNECTOR_WEB_ORIGIN'))
      .origin,
    epicClientId: optional('BOSHI_EPIC_CLIENT_ID'),
    epicFhirUrl: epicFhirUrl.href.replace(/\/+$/, ''),
    key: key ? Buffer.from(key, 'hex') : undefined,
    dataDir: required('BOSHI_CONNECTOR_DATA_DIR'),
    host: optional('BOSHI_CONNECTOR_HOST') ?? '127.0.0.1',
    port,
  };
}

function parseUrl(name: string, value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a full address, like http://localhost:8105.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError(`${name} must start with http:// or https://.`);
  }
  return url;
}
