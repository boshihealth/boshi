// Vite plugin that writes licenses.txt: the licence text of every npm package bundled into the
// production build, so the app the family opens carries the notices its dependencies require
// (Apache 2.0 for Medplum and PDF.js, the SIL Open Font License for the fonts, MIT for most others).
// Our own small plugin rather than a third-party one: it only needs the module list Vite already
// has, and it keeps the dependency list short.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** The served path, linked from Settings → About this server. */
export const LICENSES_FILE = 'licenses.txt';

export interface BundledPackage {
  name: string;
  version: string;
  license: string;
  /** Licence and notice files shipped in the package, in name order. */
  files: { name: string; text: string }[];
}

/**
 * The folder of the npm package a module comes from, or undefined for our own code.
 * Handles scoped packages and nested node_modules; ignores Vite's "\0" prefix and "?query".
 */
export function packageDirOf(moduleId: string): string | undefined {
  const id = moduleId.replace(/^\0/, '').split('?')[0]?.replaceAll('\\', '/') ?? '';
  const marker = '/node_modules/';
  const at = id.lastIndexOf(marker);
  if (at < 0) {
    return undefined;
  }
  const parts = id.slice(at + marker.length).split('/');
  const depth = parts[0]?.startsWith('@') ? 2 : 1;
  if (parts.length <= depth) {
    return undefined;
  }
  return id.slice(0, at + marker.length) + parts.slice(0, depth).join('/');
}

/** package.json's licence field, in its current or older forms. */
export function licenseOf(pkg: Record<string, unknown>): string {
  const { license, licenses } = pkg;
  if (typeof license === 'string') {
    return license;
  }
  if (license && typeof license === 'object' && 'type' in license) {
    return String(license.type);
  }
  if (Array.isArray(licenses)) {
    return licenses
      .map((entry: unknown) =>
        entry && typeof entry === 'object' && 'type' in entry ? String(entry.type) : '',
      )
      .filter(Boolean)
      .join(' OR ');
  }
  return 'UNKNOWN';
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i;

/** Reads a package's name, version, licence and licence files from its folder. */
export function readPackage(dir: string): BundledPackage {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const files = readdirSync(dir)
    .filter((name) => LICENSE_FILE.test(name))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8').trim() }));
  return {
    name: typeof pkg.name === 'string' ? pkg.name : dir,
    version: typeof pkg.version === 'string' ? pkg.version : '',
    license: licenseOf(pkg),
    files,
  };
}

/** The text of licenses.txt. `own` is Boshi's own licence and notice, shown first. */
export function formatLicenses(own: { name: string; text: string }[], packages: BundledPackage[]) {
  const rule = '='.repeat(78);
  const sorted = [...packages].sort((a, b) => a.name.localeCompare(b.name));
  const out = [
    'Boshi Health web app: open-source licences',
    '',
    'Boshi Health is free software under the Apache License 2.0, built on Medplum.',
    'This file lists the open-source packages bundled into this web app, each with',
    'the licence and notice files it ships.',
    '',
    ...own.flatMap((file) => [rule, `Boshi Health: ${file.name}`, rule, '', file.text, '']),
    rule,
    `Bundled packages (${String(sorted.length)})`,
    rule,
    '',
    ...sorted.map((p) => `${p.name} ${p.version} (${p.license})`),
    '',
  ];
  for (const p of sorted) {
    out.push(rule, `${p.name} ${p.version}`, `Licence: ${p.license}`, rule, '');
    if (p.files.length === 0) {
      out.push(`(The package ships no licence file; its package.json says: ${p.license}.)`, '');
    }
    for (const file of p.files) {
      out.push(`--- ${file.name} ---`, '', file.text, '');
    }
  }
  return out.join('\n');
}

const COPYLEFT = /\b(A?GPL|LGPL|SSPL|EUPL|CC-BY-NC)/i;

/**
 * True when a licence leaves no permissive choice: GPL-family and similar licences must not be
 * bundled into Boshi (AGENTS.md). "MIT OR GPL-3.0" is fine, as we take the MIT option.
 */
export function isCopyleftOnly(license: string): boolean {
  return license
    .replace(/[()]/g, '')
    .split(/\s+OR\s+/i)
    .every((choice) => COPYLEFT.test(choice));
}

/**
 * Emits licenses.txt next to index.html in production builds. The dev server answers
 * /licenses.txt with a short note instead, as it bundles nothing.
 */
export function licensesPlugin(options: { ownFiles: string[] }): Plugin {
  return {
    name: 'boshi-licenses',
    configureServer(server) {
      server.middlewares.use(`/${LICENSES_FILE}`, (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('The full list of open-source licences is made by the production build.\n');
      });
    },
    generateBundle(_options, bundle) {
      const dirs = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') {
          continue;
        }
        for (const [id, info] of Object.entries(output.modules)) {
          // Skip modules tree-shaken away entirely; CSS (fonts, Mantine styles) has no JS left.
          const dir = packageDirOf(id);
          if (dir && (info.renderedLength > 0 || /\.css($|\?)/.test(id))) {
            dirs.add(dir);
          }
        }
      }
      const packages = [...dirs].filter((dir) => existsSync(join(dir, 'package.json')));
      const read = packages.map(readPackage);
      // The same package can sit in two node_modules folders at the same version.
      const unique = [...new Map(read.map((p) => [`${p.name}@${p.version}`, p])).values()];
      const forbidden = unique.filter((p) => isCopyleftOnly(p.license));
      if (forbidden.length > 0) {
        this.error(
          `Copyleft licence in the bundle: ${forbidden.map((p) => `${p.name} (${p.license})`).join(', ')}`,
        );
      }
      const own = options.ownFiles.map((path) => ({
        name: path.split('/').pop() ?? path,
        text: readFileSync(path, 'utf8').trim(),
      }));
      this.emitFile({
        type: 'asset',
        fileName: LICENSES_FILE,
        source: formatLicenses(own, unique),
      });
    },
  };
}
