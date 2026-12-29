/** Settings, all from the environment (see deploy/compose.yaml). Nothing secret has a default. */
export interface Config {
  /** Medplum's API, as this service reaches it (inside Docker: http://medplum-server:8103/). */
  medplumUrl: string;
  /** Medplum's super-admin client (BOSHI_SETUP_CLIENT_ID/SECRET in deploy/.env). */
  clientId: string;
  clientSecret: string;
  /**
   * The address families open Boshi's web app at. Links are built from this, never from the
   * request's Host header, so a forged Host can't point a link at another site.
   */
  webOrigin: string;
  /** The address that works on the home network without a VPN, when webOrigin needs one. */
  homeOrigin: string | undefined;
  /** Where usage counts wait to be sent (a volume in Compose). */
  dataDir: string;
  /** BOSHI_USAGE_DATA: whether households on this server may send anonymous usage data. */
  usageData: boolean;
  /** BOSHI_UPDATE_CHECK: whether to ask GitHub about once a day for a newer Boshi. */
  updateCheck: boolean;
  /** GitHub's list of Boshi's releases. Only tests change it. */
  releasesUrl: string;
  host: string;
  port: number;
}

export class ConfigError extends Error {}

export function readConfig(env: Record<string, string | undefined>): Config {
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) {
      throw new ConfigError(`Set ${name}.`);
    }
    return value;
  };
  const port = Number(env.BOSHI_ACCOUNTS_PORT ?? '8104');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('BOSHI_ACCOUNTS_PORT must be a port number.');
  }
  const home = env.BOSHI_ACCOUNTS_HOME_ORIGIN?.trim();
  return {
    medplumUrl: withTrailingSlash(
      parseHttpUrl('BOSHI_ACCOUNTS_MEDPLUM_URL', required('BOSHI_ACCOUNTS_MEDPLUM_URL')).href,
    ),
    clientId: required('BOSHI_ACCOUNTS_CLIENT_ID'),
    clientSecret: required('BOSHI_ACCOUNTS_CLIENT_SECRET'),
    webOrigin: parseHttpUrl('BOSHI_ACCOUNTS_WEB_ORIGIN', required('BOSHI_ACCOUNTS_WEB_ORIGIN'))
      .origin,
    homeOrigin: home ? parseHttpUrl('BOSHI_HOME_ORIGIN', home).origin : undefined,
    dataDir: env.BOSHI_ACCOUNTS_DATA_DIR?.trim() ? env.BOSHI_ACCOUNTS_DATA_DIR.trim() : './data',
    usageData: isOn(env.BOSHI_USAGE_DATA),
    updateCheck: isOn(env.BOSHI_UPDATE_CHECK),
    releasesUrl: parseHttpUrl(
      'BOSHI_RELEASES_URL',
      env.BOSHI_RELEASES_URL?.trim()
        ? env.BOSHI_RELEASES_URL.trim()
        : 'https://api.github.com/repos/boshihealth/boshi/releases',
    ).href,
    host: env.BOSHI_ACCOUNTS_HOST?.trim() ? env.BOSHI_ACCOUNTS_HOST.trim() : '127.0.0.1',
    port,
  };
}

/** On unless it says otherwise. Anything that isn't clearly "on" counts as off. */
function isOn(value: string | undefined): boolean {
  return ['', 'on', 'true', 'yes', '1'].includes((value ?? '').trim().toLowerCase());
}

function parseHttpUrl(name: string, value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a full address, like http://localhost:8103.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError(`${name} must start with http:// or https://.`);
  }
  return url;
}

function withTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}
