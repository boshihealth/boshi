import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store, StoreError } from './store.ts';

let dir: string;
const key = randomBytes(32);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'boshi-store-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const addLogin = (store: Store, household: string) =>
  store.update((data) => {
    data.logins[household] = { clientId: household, clientSecret: 'made-up-secret' };
  });

describe('Store', () => {
  it('keeps data across restarts, encrypted and private to this service', async () => {
    const store = await Store.open(dir, key);
    await Promise.all([addLogin(store, 'doe'), addLogin(store, 'roe')]);

    expect(Object.keys((await Store.open(dir, key)).read().logins)).toEqual(['doe', 'roe']);
    const file = join(dir, 'connections.enc');
    expect(await readFile(file, 'utf8')).not.toContain('made-up-secret');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['connections.enc']);
  });

  it('refuses another key or a changed file, and leaves the file alone', async () => {
    await addLogin(await Store.open(dir, key), 'doe');
    const file = join(dir, 'connections.enc');
    const saved = await readFile(file, 'utf8');

    await expect(Store.open(dir, randomBytes(32))).rejects.toThrow(StoreError);
    expect(await readFile(file, 'utf8')).toBe(saved);

    const changed = JSON.parse(saved) as { data: string };
    const bytes = Buffer.from(changed.data, 'base64');
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    await writeFile(file, JSON.stringify({ ...changed, data: bytes.toString('base64') }));
    await expect(Store.open(dir, key)).rejects.toThrow(StoreError);
  });

  it('keeps the old data when a change fails, and carries on', async () => {
    const store = await Store.open(dir, key);
    await addLogin(store, 'doe');
    await expect(
      store.update((data) => {
        data.logins = {};
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(Object.keys(store.read().logins)).toEqual(['doe']);
    await addLogin(store, 'roe');
    expect(Object.keys(store.read().logins)).toEqual(['doe', 'roe']);
  });
});
