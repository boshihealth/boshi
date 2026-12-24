import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatLicenses,
  isCopyleftOnly,
  licenseOf,
  packageDirOf,
  readPackage,
} from './licenses.ts';

describe('packageDirOf', () => {
  it('finds plain and scoped packages', () => {
    expect(packageDirOf('/repo/node_modules/react/index.js')).toBe('/repo/node_modules/react');
    expect(packageDirOf('/repo/node_modules/@medplum/core/dist/esm/index.mjs')).toBe(
      '/repo/node_modules/@medplum/core',
    );
  });

  it('uses the innermost node_modules and drops prefixes and queries', () => {
    expect(packageDirOf('\0/repo/node_modules/a/node_modules/b/x.mjs?url')).toBe(
      '/repo/node_modules/a/node_modules/b',
    );
  });

  it('skips our own code', () => {
    expect(packageDirOf('/repo/apps/web/src/main.tsx')).toBeUndefined();
    expect(packageDirOf('/repo/packages/forms/src/index.ts')).toBeUndefined();
  });
});

describe('licenseOf', () => {
  it('reads current and older package.json forms', () => {
    expect(licenseOf({ license: 'MIT' })).toBe('MIT');
    expect(licenseOf({ license: { type: 'BSD-3-Clause' } })).toBe('BSD-3-Clause');
    expect(licenseOf({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toBe(
      'MIT OR Apache-2.0',
    );
    expect(licenseOf({})).toBe('UNKNOWN');
  });
});

describe('isCopyleftOnly', () => {
  it('flags GPL-family licences unless a permissive choice exists', () => {
    expect(isCopyleftOnly('GPL-3.0-only')).toBe(true);
    expect(isCopyleftOnly('AGPL-3.0')).toBe(true);
    expect(isCopyleftOnly('(MIT OR GPL-3.0)')).toBe(false);
    expect(isCopyleftOnly('Apache-2.0')).toBe(false);
    expect(isCopyleftOnly('OFL-1.1')).toBe(false);
  });
});

describe('readPackage and formatLicenses', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('collects licence and notice files and lists each package', () => {
    dir = mkdtempSync(join(tmpdir(), 'boshi-licenses-'));
    const pkg = join(dir, 'node_modules', 'example');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, 'package.json'),
      '{"name":"example","version":"1.2.3","license":"MIT"}',
    );
    writeFileSync(join(pkg, 'LICENSE.md'), 'MIT licence text\n');
    writeFileSync(join(pkg, 'NOTICE'), 'Example notice\n');
    writeFileSync(join(pkg, 'README.md'), 'not a licence');

    const read = readPackage(pkg);
    expect(read).toEqual({
      name: 'example',
      version: '1.2.3',
      license: 'MIT',
      files: [
        { name: 'LICENSE.md', text: 'MIT licence text' },
        { name: 'NOTICE', text: 'Example notice' },
      ],
    });

    const text = formatLicenses([{ name: 'NOTICE', text: 'Boshi notice' }], [read]);
    expect(text).toContain('Boshi notice');
    expect(text).toContain('example 1.2.3 (MIT)');
    expect(text).toContain('--- NOTICE ---\n\nExample notice');
  });
});
