// Boshi accounts service: invite links, re-sent invites and admin password resets.
// Settings come from the environment (see deploy/compose.yaml and deploy/README.md).
import { ConfigError, readConfig } from './config.ts';
import { HttpMedplum } from './medplum.ts';
import { BASE_PATH, createAccountsServer } from './server.ts';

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

const server = createAccountsServer({
  api,
  webOrigin: config.webOrigin,
  log: (line) => {
    console.log(`accounts: ${line}`);
  },
});

server.listen(config.port, config.host, () => {
  console.log(
    `accounts: listening on ${config.host}:${String(config.port)}${BASE_PATH}; links use ${config.webOrigin}`,
  );
});

const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
