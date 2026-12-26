// Boshi backup service: makes an encrypted backup of everything, for whoever runs the server to
// download from the web app. Settings come from deploy/compose.yaml.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chown, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { BackupError, Backups } from './backups.ts';
import { BASE_PATH, createBackupServer } from './server.ts';

const env = process.env;
const accountsUrl = env.BOSHI_BACKUP_ACCOUNTS_URL ?? 'http://accounts:8104';
const medplumUrl = env.BOSHI_BACKUP_MEDPLUM_URL ?? 'http://medplum-server:8103';
const deployDir = env.BOSHI_BACKUP_DEPLOY_DIR ?? '/deploy';
const keyDir = env.BOSHI_BACKUP_KEY_DIR ?? '/backup-key';
const workDir = env.BOSHI_BACKUP_WORK_DIR ?? '/work';
const port = 8107;

const log = (line: string) => {
  console.log(`backup: ${line}`);
};

/** The accounts service knows who runs the server; it checks the token with Medplum each time. */
async function runsServer(token: string): Promise<boolean> {
  const response = await fetch(new URL('/api/accounts/me/server', accountsUrl), {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => undefined);
  if (response?.status === 401) {
    throw new BackupError(401, 'unauthorized', 'Please sign in again.');
  }
  if (response?.status === 403) {
    return false;
  }
  if (!response?.ok) {
    throw new BackupError(
      502,
      'accounts_error',
      'Boshi couldn’t check who you are. Please try again in a minute.',
    );
  }
  return ((await response.json()) as { runsServer?: boolean }).runsServer === true;
}

/** When the passphrase was set. Missing too if the two halves of the key don't belong together. */
const passphraseSetAt = async () => {
  try {
    const locked = await readFile(join(keyDir, 'locked.age'));
    const publicHalf = await readFile(join(keyDir, 'public.txt'), 'utf8');
    const fits = /^# locked\.age (\S+)$/m.exec(publicHalf)?.[1];
    if (!locked.length || (fits && fits !== createHash('sha256').update(locked).digest('hex'))) {
      return undefined;
    }
    return (await stat(join(keyDir, 'locked.age'))).mtime.toISOString();
  } catch {
    return undefined;
  }
};

/**
 * The Medplum image this database belongs to: what is running, not what compose.yaml would start
 * next. A restore needs the same version.
 */
async function medplumImage(): Promise<string> {
  const response = await fetch(new URL('/healthcheck', medplumUrl), {
    signal: AbortSignal.timeout(20_000),
  });
  const { version } = (await response.json()) as { version?: string };
  const number = /^\d+\.\d+\.\d+/.exec(version ?? '')?.[0];
  if (!number) {
    throw new Error('Medplum did not say which version it is');
  }
  const compose = await readFile(join(deployDir, 'compose.yaml'), 'utf8');
  const image = /^ *image: (medplum\/medplum-server):/m.exec(compose)?.[1];
  return `${image ?? 'medplum/medplum-server'}:${number}`;
}

const run = promisify(execFile);
const script = (name: string) => join(import.meta.dirname, '..', name);

/** Runs set-passphrase.sh, which reads both from its input: a command line can be seen by others. */
const setPassphrase = async (passphrase: string, current: string): Promise<boolean> => {
  const running = run('bash', [script('set-passphrase.sh')]);
  running.child.stdin?.end(`${passphrase}\n${current}\n`);
  try {
    await running;
    return true;
  } catch (err) {
    if ((err as { code?: unknown }).code === 3) {
      return false;
    }
    log('setting the passphrase failed');
    throw err;
  }
};

const clear = async () => {
  for (const name of await readdir(workDir)) {
    await rm(join(workDir, name), { recursive: true, force: true });
  }
};

const backups = new Backups({
  runsServer,
  passphraseSetAt,
  setPassphrase,
  clear,
  make: async (name) => {
    try {
      await run('bash', [script('make-backup.sh'), name, await medplumImage()]);
    } catch (err) {
      // The tools' own words, without the command.
      const { stderr } = err as { stderr?: string };
      throw stderr ? new Error(stderr.trim().slice(0, 500)) : err;
    }
    return (await stat(join(workDir, `${name}.tar`))).size;
  },
  log,
});

// Docker makes the key's folder if it isn't there, owned by root. Whoever owns Boshi's folder needs
// it too, for deploy/scripts/backup.sh.
try {
  const { uid, gid } = await stat(deployDir);
  await chown(keyDir, uid, gid);
} catch {
  log('could not hand the backup-key folder to the owner of the deploy folder');
}
// Whatever a restart left behind.
await clear();
setInterval(() => void backups.dropOld(), 60_000).unref();

const server = createBackupServer({ backups, workDir, log });
server.listen(port, '0.0.0.0', () => {
  log(`listening on port ${String(port)}${BASE_PATH}`);
});

const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
