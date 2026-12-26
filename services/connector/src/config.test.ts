import { describe, expect, it } from 'vitest';
import { ConfigError, readConfig } from './config.ts';

const env = {
  BOSHI_CONNECTOR_MEDPLUM_URL: 'http://medplum-server:8103',
  BOSHI_CONNECTOR_WEB_ORIGIN: 'http://localhost:8105/',
  BOSHI_CONNECTOR_DATA_DIR: '/data',
};

describe('readConfig', () => {
  it('starts without the Epic client IDs and key, as Compose passes them (empty)', () => {
    expect(
      readConfig({
        ...env,
        BOSHI_CONNECTOR_KEY: '',
        BOSHI_EPIC_CLIENT_ID: '',
        BOSHI_EPIC_PRODUCTION_CLIENT_ID: '',
      }),
    ).toEqual({
      medplumUrl: 'http://medplum-server:8103/',
      webOrigin: 'http://localhost:8105',
      epicTestClientId: undefined,
      epicClientId: undefined,
      key: undefined,
      dataDir: '/data',
      host: '127.0.0.1',
      port: 8106,
    });
  });

  it('refuses a weak key without repeating it', () => {
    const weak = () => readConfig({ ...env, BOSHI_CONNECTOR_KEY: 'hunter2' });
    expect(weak).toThrow(ConfigError);
    expect(weak).not.toThrow(/hunter2/);
  });
});
