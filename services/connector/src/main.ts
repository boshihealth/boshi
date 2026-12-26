// Boshi connector service: signs in to patient portals, brings records in, and keeps the portals'
// tokens encrypted.
// Settings come from the environment (see deploy/compose.yaml and deploy/README.md).
import { ConfigError, readConfig } from './config.ts';
import { Connections } from './connections.ts';
import { HealthSystems } from './health-systems.ts';
import { Medplum } from './medplum.ts';
import { BASE_PATH, createConnectorServer } from './server.ts';
import { Store, StoreError } from './store.ts';

const log = (line: string) => {
  console.log(`connector: ${line}`);
};

let config;
let store;
try {
  config = readConfig(process.env);
  store = config.key && (await Store.open(config.dataDir, config.key));
} catch (err) {
  if (err instanceof ConfigError || err instanceof StoreError) {
    console.error(`connector: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

const connections = new Connections({
  medplum: new Medplum(config.medplumUrl),
  webOrigin: config.webOrigin,
  epicTestClientId: config.epicTestClientId,
  epicClientId: config.epicClientId,
  healthSystems: await HealthSystems.load(),
  store,
  log,
});
const server = createConnectorServer({ connections, webOrigin: config.webOrigin, log });

const { host, port, key, epicTestClientId, epicClientId } = config;
server.listen(port, host, () => {
  log(
    `listening on ${host}:${String(port)}${BASE_PATH}; portals return to ${connections.redirectUri}`,
  );
  // Runs anyway, so the rest of Boshi doesn't depend on a portal being set up.
  if (!key) {
    log('not set up: BOSHI_CONNECTOR_KEY is missing');
  }
  if (!epicTestClientId && !epicClientId) {
    log('not set up: BOSHI_EPIC_CLIENT_ID and BOSHI_EPIC_PRODUCTION_CLIENT_ID are missing');
  }
});

// Looks every minute whether a nightly update is due, also one missed while the server was off.
setInterval(() => void connections.updateDue(), 60_000).unref();

const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
