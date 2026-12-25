import { describe, expect, it } from 'vitest';
import { ConfigError, EPIC_SANDBOX_FHIR_URL, readConfig } from './config.ts';

const env = {
  BOSHI_CONNECTOR_MEDPLUM_URL: 'http://medplum-server:8103',
  BOSHI_CONNECTOR_WEB_ORIGIN: 'http://localhost:8105/',
  BOSHI_CONNECTOR_DATA_DIR: '/data',
};

describe('readConfig', () => {
  it('starts without the Epic client ID and key, as Compose passes them (empty)', () => {
    expect(readConfig({ ...env, BOSHI_CONNECTOR_KEY: '', BOSHI_EPIC_CLIENT_ID: '' })).toEqual({
      medplumUrl: 'http://medplum-server:8103/',
      webOrigin: 'http://localhost:8105',
      epicClientId: undefined,
      epicFhirUrl: EPIC_SANDBOX_FHIR_URL,
      key: undefined,
      dataDir: '/data',
      host: '127.0.0.1',
      port: 8106,
    });
  });

  it('refuses a weak key without repeating it, and an unencrypted portal address', () => {
    const weak = () => readConfig({ ...env, BOSHI_CONNECTOR_KEY: 'hunter2' });
    expect(weak).toThrow(ConfigError);
    expect(weak).not.toThrow(/hunter2/);
    expect(() => readConfig({ ...env, BOSHI_EPIC_FHIR_URL: 'http://portal.example/R4' })).toThrow(
      ConfigError,
    );
  });
});
