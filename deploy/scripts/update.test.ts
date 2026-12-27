// Runs update.sh for real, on a throwaway git repository, with stand-ins for GitHub, Docker, age and
// the backup script. No container is touched. Made-up data only.
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const deploy = join(import.meta.dirname, '..');

/**
 * Stands in for Docker. $FAKE holds which Medplum "runs" (medplum), the last data step done (data),
 * a log of what was asked (log), and the version that refuses to start, if any (broken).
 */
const FAKE_DOCKER = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"$FAKE/log"
case "$*" in
  info*) echo "$FAKE" ;;
  pull*) ;;
  *"ps -a --format {{.Image}} medplum-server") echo "medplum/medplum-server:$(cat "$FAKE/medplum")" ;;
  *"ps -a --format {{.State}} {{.Health}} medplum-server")
    if [[ "$(cat "$FAKE/medplum")" == "$(cat "$FAKE/broken" 2>/dev/null)" ]]; then echo "exited "
    else echo "running healthy"; fi ;;
  *"ps -a --format"*) echo "running healthy" ;;
  *psql*)
    if [[ -f "$FAKE/data-failed" ]]; then echo "47 0 1"; else echo "47 0 0"; fi ;;
  *"up -d"*medplum-server)
    version=""
    for arg in "$@"; do
      if [[ "$arg" == *.yaml ]]; then
        found="$(sed -n 's/^ *image: medplum.medplum-server:\\(.*\\)$/\\1/p' "$arg")"
        version="\${found:-$version}"
      fi
    done
    echo "$version" >"$FAKE/medplum" ;;
esac
`;
const FAKE_BACKUP = `#!/usr/bin/env bash
if [[ -f "$FAKE/backup-fails" ]]; then echo "The backup did not finish" >&2; exit 1; fi
mkdir -p "$1/boshi-backup-1" && touch "$1/boshi-backup-1/SHA256SUMS"
echo "BACKUP MADE" >>"$FAKE/log"
echo "Backup saved: $1/boshi-backup-1 (4.0K)"
`;

let dir: string;
let fake: string;
let clone: string;
let github: Server;
let release: Record<string, unknown> | undefined;
let env: NodeJS.ProcessEnv;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

const setFake = (name: string, text: string) => {
  writeFileSync(join(fake, name), text);
};
const log = () => (existsSync(join(fake, 'log')) ? readFileSync(join(fake, 'log'), 'utf8') : '');
const medplumNow = () => readFileSync(join(fake, 'medplum'), 'utf8').trim();

/** Commits a release of the made-up Boshi, and tags it. */
function makeRelease(work: string, version: string, medplum: string, path: string[]) {
  mkdirSync(join(work, 'deploy/scripts'), { recursive: true });
  cpSync(join(deploy, '../boshi'), join(work, 'boshi'));
  // Each release's script differs a little, as real ones will, so the hand-over is tested too.
  const script = readFileSync(join(deploy, 'scripts/update.sh'), 'utf8');
  writeFileSync(join(work, 'deploy/scripts/update.sh'), `${script}\n# Release ${version}\n`);
  writeFileSync(join(work, 'deploy/scripts/backup.sh'), FAKE_BACKUP);
  writeFileSync(
    join(work, 'deploy/compose.yaml'),
    `services:\n  postgres:\n    image: postgres:16.16\n  medplum-server:\n    image: medplum/medplum-server:${medplum}\n`,
  );
  writeFileSync(join(work, 'deploy/medplum-versions.txt'), `# list\n${path.join('\n')}\n`);
  writeFileSync(
    join(work, 'package.json'),
    `{\n  "name": "boshi",\n  "version": "${version}",\n  "private": true\n}\n`,
  );
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', `Release ${version}`);
  git(work, 'tag', `v${version}`);
}

function update(...args: string[]): Promise<{ code: number; text: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      join(clone, 'boshi'),
      ['update', ...args],
      { cwd: clone, env },
      (error, stdout, stderr) => {
        resolve({ code: error ? Number(error.code) : 0, text: stdout + stderr });
      },
    );
    child.stdin?.end();
  });
}
const updateNow = () => update('--yes', '--backup-to', join(dir, 'backups'));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'boshi-update-'));
  fake = join(dir, 'fake');
  const bin = join(dir, 'bin');
  const work = join(dir, 'work');
  for (const folder of [fake, bin, work]) {
    mkdirSync(folder);
  }
  for (const [name, text] of Object.entries({
    docker: FAKE_DOCKER,
    age: '#!/bin/sh\n',
    'age-keygen': '#!/bin/sh\n',
  })) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  setFake('medplum', '5.3.1\n');

  git(work, 'init', '-q', '-b', 'main');
  makeRelease(work, '0.1.0', '5.3.1', ['5.3.1']);
  makeRelease(work, '0.2.0', '6.0.1', ['5.3.4', '5.4.2', '6.0.1']);
  clone = join(dir, 'clone');
  git(dir, 'clone', '-q', '--no-tags', work, clone);
  git(clone, 'reset', '-q', '--hard', git(work, 'rev-parse', 'v0.1.0'));

  release = {
    tag_name: 'v0.2.0',
    prerelease: false,
    body: 'Notes that try to look like a field: "tag_name": "v9.9.9"',
  };
  github = createServer((req, res) => {
    const found =
      release && ['/latest', `/tags/${String(release.tag_name)}`].includes(req.url ?? '');
    res.writeHead(found ? 200 : 404).end(JSON.stringify(found ? release : { message: 'None' }));
  });
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve));
  env = {
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: dir,
    FAKE: fake,
    BOSHI_UPDATE_POLL: '0',
    BOSHI_RELEASES_URL: `http://127.0.0.1:${String((github.address() as AddressInfo).port)}`,
  };
});

afterEach(async () => {
  await new Promise((resolve) => github.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

describe('boshi update', () => {
  it('backs up, goes through every Medplum version, then starts Boshi', async () => {
    const { code, text } = await updateNow();
    expect(text).toContain('5.3.1 → 5.3.4 → 5.4.2 → 6.0.1');
    expect(text).toContain('Boshi is now at 0.2.0');
    expect(code).toBe(0);
    expect(medplumNow()).toBe('6.0.1');
    expect(git(clone, 'describe', '--tags')).toBe('v0.2.0');
    const lines = log().split('\n');
    const at = (part: string) => lines.findIndex((line) => line.includes(part));
    expect(at('compose stop')).toBeLessThan(at('BACKUP MADE'));
    expect(at('BACKUP MADE')).toBeLessThan(at('compose build'));
    expect(at('compose build')).toBeLessThan(at('up -d medplum-server'));
    expect(lines.filter((line) => line.endsWith('up -d medplum-server'))).toHaveLength(3);
    expect(existsSync(join(clone, '.git/boshi-update'))).toBe(false);
    expect((await update()).text).toContain('Boshi 0.2.0 is up to date.');
  });

  it('only looks with --check, and changes nothing without a yes', async () => {
    const looked = await update('--check');
    expect(looked).toMatchObject({ code: 0 });
    expect(looked.text).toContain('Version 0.2.0 is available');
    expect(log()).toBe('');
    const asked = await update();
    expect(asked.code).toBe(1);
    expect(asked.text).toContain('Nothing was changed.');
    expect(log()).not.toContain('compose stop');
    expect(medplumNow()).toBe('5.3.1');
  });

  it('says so when there are no releases yet, or no internet', async () => {
    release = undefined;
    expect(await update('--check')).toMatchObject({
      code: 0,
      text: 'Boshi has no releases yet, so there is nothing to update to. You have 0.1.0.\n',
    });
    env.BOSHI_RELEASES_URL = 'http://127.0.0.1:1';
    const offline = await update();
    expect(offline.code).toBe(1);
    expect(offline.text).toContain("GitHub can't be reached");
  });

  it('refuses changed files, own commits, and going back', async () => {
    writeFileSync(join(clone, 'package.json'), '{\n  "version": "0.1.0"\n}\n');
    expect((await updateNow()).text).toContain("Some of Boshi's own files were changed here");
    git(clone, 'commit', '-qam', 'Mine');
    expect((await updateNow()).text).toContain('has changes (commits)');
    release = { tag_name: 'v0.0.9' };
    expect((await update()).text).toContain('is newer than the latest release');
    const back = await update('0.0.9');
    expect(back.code).toBe(1);
    expect(back.text).toContain("isn't possible this way");
    expect(log()).not.toContain('compose stop');
  });

  it('goes back to the old version when the backup fails', async () => {
    setFake('backup-fails', '');
    const { code, text } = await updateNow();
    expect(code).toBe(1);
    expect(text).toContain('Boshi 0.1.0 is running again');
    expect(log()).toContain('compose start');
    expect(medplumNow()).toBe('5.3.1');
    expect(readFileSync(join(clone, 'package.json'), 'utf8')).toContain('0.1.0');
    expect(existsSync(join(clone, '.git/boshi-update'))).toBe(false);
  });

  it('stops at a Medplum version that fails, says how to restore, and carries on later', async () => {
    const before = git(clone, 'rev-parse', 'HEAD');
    setFake('broken', '5.4.2');
    const failed = await updateNow();
    expect(failed.code).toBe(1);
    expect(failed.text).toContain('Medplum 5.4.2 did not start.');
    expect(failed.text).toContain(`git checkout --detach ${before}`);
    expect(failed.text).toContain(
      `bash scripts/restore.sh "${join(dir, 'backups/boshi-backup-1')}" --skip-backup`,
    );
    expect(medplumNow()).toBe('5.4.2');
    expect((await update('--check')).text).toContain("isn't finished");

    rmSync(join(fake, 'broken'));
    rmSync(join(fake, 'log'));
    const again = await updateNow();
    expect(again.text).toContain('Boshi is now at 0.2.0');
    expect(again.code).toBe(0);
    expect(log()).not.toContain('BACKUP MADE');
    expect(log()).toContain('--force-recreate medplum-server');
    expect(medplumNow()).toBe('6.0.1');
  });

  it("doesn't start while Medplum is still moving data, or can't", async () => {
    setFake('data-failed', '');
    const { code, text } = await updateNow();
    expect(code).toBe(1);
    expect(text).toContain("hasn't finished moving data");
    expect(log()).not.toContain('compose stop');
  });

  it("refuses a release that doesn't list the way from the Medplum here", async () => {
    setFake('medplum', '5.2.0');
    writeFileSync(
      join(clone, 'deploy/compose.yaml'),
      readFileSync(join(clone, 'deploy/compose.yaml'), 'utf8').replace('5.3.1', '5.2.0'),
    );
    git(clone, 'update-index', '--assume-unchanged', 'deploy/compose.yaml');
    const { code, text } = await updateNow();
    expect(code).toBe(1);
    expect(text).toContain("doesn't say how to get from Medplum 5.2.0 to 6.0.1");
  });
});

describe('medplum-versions.txt', () => {
  const versions = readFileSync(join(deploy, 'medplum-versions.txt'), 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('.').map(Number) as [number, number, number]);

  it('ends at the version in compose.yaml', () => {
    const compose = readFileSync(join(deploy, 'compose.yaml'), 'utf8');
    expect(versions.at(-1)?.join('.')).toBe(
      /^ *image: medplum\/medplum-server:(.*)$/m.exec(compose)?.[1],
    );
  });

  it('skips no minor version', () => {
    for (const [i, [major, minor]] of versions.entries()) {
      const next = versions[i + 1];
      if (next) {
        expect([`${String(major)}.${String(minor + 1)}`, `${String(major + 1)}.0`]).toContain(
          `${String(next[0])}.${String(next[1])}`,
        );
      }
    }
  });
});
