// Runs home-network.sh for real, on a made-up settings file.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = join(import.meta.dirname, 'home-network.sh');
const VPN = 'https://boshi.vpn.example';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'boshi-home-'));
  file = join(dir, 'settings');
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

const start = (origin: string, port = '8105') => {
  writeFileSync(
    file,
    `BOSHI_WEB_ORIGIN=${origin}\nBOSHI_WEB_PORT=${port}\nSECRET="two\nlines"\nBOSHI_BIND_ADDRESS=127.0.0.1\n`,
    { mode: 0o600 },
  );
};
const env = () => ({ ...process.env, BOSHI_SETTINGS_FILE: file });
const run = (...args: string[]) =>
  execFileSync('bash', [script, ...args], { env: env(), encoding: 'utf8' });
const setting = (name: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith(`${name}=`))
    .map((line) => line.slice(name.length + 1));

describe('home-network.sh', () => {
  it('makes the home address the main one when there is no other', () => {
    start('http://localhost:8105');
    run('192.168.1.20');
    expect(setting('BOSHI_WEB_ORIGIN')).toEqual(['http://192.168.1.20:8105']);
    expect(setting('BOSHI_HOME_ORIGIN')).toEqual(['']);
    expect(setting('BOSHI_WEB_BIND_ADDRESS')).toEqual(['0.0.0.0']);
    // The other ports stay on this computer.
    expect(setting('BOSHI_BIND_ADDRESS')).toEqual(['127.0.0.1']);

    // The router gave out another address.
    run('192.168.1.21');
    expect(setting('BOSHI_WEB_ORIGIN')).toEqual(['http://192.168.1.21:8105']);
  });

  it('keeps an address for a VPN, and adds the home one', () => {
    start(VPN, '9000');
    const said = run('10.0.0.5');
    expect(setting('BOSHI_WEB_ORIGIN')).toEqual([VPN]);
    expect(setting('BOSHI_HOME_ORIGIN')).toEqual(['http://10.0.0.5:9000']);
    expect(said).not.toContain('lines');
    expect(readFileSync(file, 'utf8')).toContain('SECRET="two\nlines"');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('turns it off again', () => {
    start(VPN);
    run('boshi.local');
    run('--off');
    expect(setting('BOSHI_WEB_ORIGIN')).toEqual([VPN]);
    expect(setting('BOSHI_HOME_ORIGIN')).toEqual(['']);
    expect(setting('BOSHI_WEB_BIND_ADDRESS')).toEqual(['127.0.0.1']);

    start('http://localhost:8105');
    run('boshi.local');
    run('--off');
    expect(setting('BOSHI_WEB_ORIGIN')).toEqual(['http://localhost:8105']);
  });

  it('refuses an address on the internet, or one that is no address', () => {
    start(VPN);
    const before = readFileSync(file, 'utf8');
    for (const address of ['203.0.113.9', '172.32.0.1', 'a b', 'x;y']) {
      expect(spawnSync('bash', [script, address], { env: env() }).status).toBe(1);
    }
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
});
