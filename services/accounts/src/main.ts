// Boshi accounts service: invite links, re-sent invites and admin password resets.
// Settings come from the environment (see deploy/compose.yaml and deploy/README.md).
// Boshi's version, shared with the web app and the release tag.
import packageJson from '../../../package.json' with { type: 'json' };
import { ConfigError, readConfig } from './config.ts';
import { HttpMedplum } from './medplum.ts';
import { BASE_PATH, createAccountsServer } from './server.ts';
import { UpdateCheck } from './updates.ts';
import { Usage } from './usage.ts';

let config;
try {
  config = readConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`accounts: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

const api = new HttpMedplum({
  baseUrl: config.medplumUrl,
  clientId: config.clientId,
  clientSecret: config.clientSecret,
});

const log = (line: string) => {
  console.log(`accounts: ${line}`);
};

const usage = new Usage({
  api,
  dataDir: config.dataDir,
  serverAllows: config.usageData,
  boshiVersion: packageJson.version,
  log,
});

const updates = new UpdateCheck({
  dataDir: config.dataDir,
  enabled: config.updateCheck,
  currentVersion: packageJson.version,
  releasesUrl: config.releasesUrl,
  log,
});

const server = createAccountsServer({
  api,
  updates,
  usage,
  webOrigin: config.webOrigin,
  homeOrigin: config.homeOrigin,
  log,
});

server.listen(config.port, config.host, () => {
  console.log(
    `accounts: listening on ${config.host}:${String(config.port)}${BASE_PATH}; links use ${config.webOrigin}`,
  );
});

// Looks every half hour whether a day's usage summary is due, also one missed while the server was
// off. With usage data turned off, this deletes whatever was kept.
const sendUsage = () => {
  usage.sendDue().catch(() => {
    log('usage data: could not be read or saved');
  });
};
setTimeout(sendUsage, 60_000).unref();
setInterval(sendUsage, 30 * 60_000).unref();

// Looks once a day for a newer release. Asked every hour, so a failed look is tried again the same day.
const lookForUpdate = () => {
  updates.checkDue().catch(() => {
    log('update check: could not be read or saved');
  });
};
setTimeout(lookForUpdate, 90_000).unref();
setInterval(lookForUpdate, 60 * 60_000).unref();

const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
