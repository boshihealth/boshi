import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backups, type BackupStatus } from './backups.ts';
import { createBackupServer } from './server.ts';

let workDir: string;
let server: Server | undefined;
let clock: number;
let lines: string[];
const FIRST = 'made-up first passphrase';
const SET_AT = '2025-12-31T00:00:00.000Z';
let passphrase: string | undefined;
/** Finishes the backup being made: with this text in it, or not at all. */
let finish: (text?: string) => void;
let made: number;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'boshi-backup-test-'));
  clock = Date.parse('2026-01-01T00:00:00Z');
  lines = [];
  passphrase = FIRST;
  made = 0;
});
afterEach(async () => {
  server?.close();
  await rm(workDir, { recursive: true, force: true });
});

async function start() {
  const log = (line: string) => lines.push(line);
  const backups = new Backups({
    runsServer: (token) => Promise.resolve(token === 'runner'),
    passphraseSetAt: () => Promise.resolve(passphrase && SET_AT),
    setPassphrase: (next, current) => {
      if (passphrase !== undefined && current !== passphrase) {
        return Promise.resolve(false);
      }
      passphrase = next;
      return Promise.resolve(true);
    },
    make: async (name) => {
      made += 1;
      const text = await new Promise<string | undefined>((resolve) => {
        finish = resolve;
      });
      if (text === undefined) {
        throw new Error('disk full');
      }
      await writeFile(join(workDir, `${name}.tar`), text);
      return text.length;
    },
    clear: async () => {
      for (const name of await readdir(workDir)) {
        await rm(join(workDir, name));
      }
    },
    now: () => clock,
    log,
  });
  const running = createBackupServer({ backups, workDir, log });
  server = running;
  await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${String((running.address() as AddressInfo).port)}`;
  const call = (method: string, path: string, token = 'runner') =>
    fetch(`${origin}/api/backup${path}`, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  const setPassphrase = (body: { passphrase: string; current?: string }, token = 'runner') =>
    fetch(`${origin}/api/backup/passphrase`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const status = async () => (await (await call('GET', '/status')).json()) as BackupStatus;
  const make = async (text?: string) => {
    expect((await call('POST', '/start')).status).toBe(202);
    await expect.poll(() => made).toBeGreaterThan(0);
    finish(text);
    await expect.poll(async () => (await status()).state).not.toBe('making');
  };
  const ticket = async () => {
    const response = await call('POST', '/ticket');
    expect(response.status).toBe(200);
    return `${origin}${((await response.json()) as { url: string }).url}`;
  };
  return { call, status, setPassphrase, make, ticket };
}

describe('backups', () => {
  it('makes one at a time, and gives it to a plain download', async () => {
    const app = await start();
    expect(await app.status()).toEqual({ state: 'none', passphraseSetAt: SET_AT });
    await app.call('POST', '/start');
    await app.call('POST', '/start');
    await expect.poll(() => made).toBe(1);
    expect(await app.status()).toEqual({ state: 'making', passphraseSetAt: SET_AT });
    finish('locked');
    await expect.poll(app.status).toEqual({
      state: 'ready',
      file: 'boshi-backup-20260101-000000.tar',
      size: 6,
      until: '2026-01-01T01:00:00.000Z',
      passphraseSetAt: SET_AT,
    });

    const url = await app.ticket();
    const response = await fetch(url);
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="boshi-backup-20260101-000000.tar"',
    );
    expect(await response.text()).toBe('locked');
    expect(made).toBe(1);
    // The one-time address is as good as the file, so it stays out of the log.
    expect(lines.join('\n')).not.toContain(new URL(url).searchParams.get('ticket'));
  });

  it('is only for the person who runs the server', async () => {
    const app = await start();
    await app.make('locked');
    for (const [method, path] of [
      ['GET', '/status'],
      ['POST', '/start'],
      ['POST', '/ticket'],
    ] as const) {
      expect((await app.call(method, path, 'household-admin')).status).toBe(403);
      expect((await app.call(method, path, '')).status).toBe(401);
    }
    expect((await app.call('GET', '/download')).status).toBe(404);
    expect((await app.call('GET', '/download?ticket=guess')).status).toBe(404);
    expect(made).toBe(1);
  });

  it('ends a download address after ten minutes, and the backup after an hour', async () => {
    const app = await start();
    await app.make('locked');
    const url = await app.ticket();
    clock += 10 * 60_000;
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(await app.ticket())).status).toBe(200);
    clock += 50 * 60_000;
    expect((await app.status()).state).toBe('none');
    expect((await app.call('POST', '/ticket')).status).toBe(404);
    expect(await readdir(workDir)).toEqual([]);
  });

  it('says when one failed, and lets the person try again', async () => {
    const app = await start();
    await app.make();
    expect((await app.status()).state).toBe('failed');
    expect(lines).toContain('failed: disk full');
    made = 0;
    await app.make('locked');
    expect((await app.status()).state).toBe('ready');
  });

  it('makes none before a passphrase is chosen, and suggests one', async () => {
    passphrase = undefined;
    const app = await start();
    expect(await app.status()).toEqual({ state: 'none' });
    expect((await app.call('POST', '/start')).status).toBe(409);
    expect(made).toBe(0);

    const suggest = async () =>
      ((await (await app.call('POST', '/suggestion')).json()) as { passphrase: string }).passphrase;
    const words = await suggest();
    expect(words).toMatch(/^([a-z]+-){7}[a-z]+$/);
    expect(await suggest()).not.toBe(words);

    const response = await app.setPassphrase({ passphrase: ` ${words} ` });
    expect(await response.json()).toEqual({ state: 'none', passphraseSetAt: SET_AT });
    // Without the spaces a phone's keyboard may add.
    expect(passphrase).toBe(words);
    expect(lines.join('\n')).not.toContain(words);
    await app.make('locked');
  });

  it('changes the passphrase only with the current one, and drops the waiting backup', async () => {
    const app = await start();
    await app.make('locked');
    const next = 'another long passphrase';
    expect((await app.setPassphrase({ passphrase: next })).status).toBe(403);
    expect((await app.setPassphrase({ passphrase: next, current: 'a guess' })).status).toBe(403);
    expect((await app.status()).state).toBe('ready');
    expect((await app.setPassphrase({ passphrase: next, current: FIRST }, 'admin')).status).toBe(
      403,
    );
    expect(passphrase).toBe(FIRST);

    expect((await app.setPassphrase({ passphrase: next, current: FIRST })).status).toBe(200);
    expect(passphrase).toBe(next);
    expect(await app.status()).toEqual({ state: 'none', passphraseSetAt: SET_AT });
    expect(await readdir(workDir)).toEqual([]);
    // Guessing is slowed down.
    await app.setPassphrase({ passphrase: next, current: 'guess' });
    expect((await app.setPassphrase({ passphrase: next, current: 'guess' })).status).toBe(429);
  });

  it('refuses a passphrase that is short or has a line break, or while a backup is made', async () => {
    const app = await start();
    const current = FIRST;
    expect((await app.setPassphrase({ passphrase: 'too short', current })).status).toBe(400);
    expect(
      (await app.setPassphrase({ passphrase: 'two lines of\nmade-up text', current })).status,
    ).toBe(400);
    await app.call('POST', '/start');
    expect((await app.setPassphrase({ passphrase: 'long enough by far', current })).status).toBe(
      409,
    );
    expect(passphrase).toBe(FIRST);
    await expect.poll(() => made).toBe(1);
    finish();
  });
});
