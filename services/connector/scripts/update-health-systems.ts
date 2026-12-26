// Makes src/health-systems.json from Epic's public list of the health systems that use it. Epic asks
// apps not to look the list up live, but to download it regularly and host their own copy, so
// Boshi ships one. Run it before each release:
//   npm run update-health-systems -w @boshi/connector
// The full list is about 100 MB, nearly all of it clinic addresses. This keeps what helps someone
// find their portal: names, states, cities and the names of hospitals.
import { readFile, writeFile } from 'node:fs/promises';

const SOURCE = 'https://open.epic.com/Endpoints/Brands';
const TARGET = new URL('../src/health-systems.json', import.meta.url);
/** Fewer than this means the list changed shape or came through broken: keep the one we have. */
const AT_LEAST = 1000;
/** Clinics mostly repeat the health system's name; hospitals often have one of their own. */
const HOSPITAL = /\b(hospital|medical cent(er|re)|infirmary)\b/i;

interface Entry {
  resourceType: string;
  id: string;
  name?: string;
  status?: string;
  address?: string | { city?: string; state?: string }[];
  partOf?: { reference?: string };
  endpoint?: { reference?: string }[];
}

const clean = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
const idOf = (reference: string | undefined) => reference?.split(/[:/]/).at(-1) ?? '';
const sorted = (values: Iterable<string>) => {
  // Once each, whatever the capitals.
  const unique = new Map([...values].filter(Boolean).map((v) => [v.toLowerCase(), v]));
  return [...unique.values()].sort((a, b) => a.localeCompare(b, 'en'));
};
const titleCase = (text: string) =>
  text.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());

async function load(): Promise<string> {
  // A file already downloaded, or Epic's address.
  const file = process.argv[2];
  if (file) {
    return readFile(file, 'utf8');
  }
  const response = await fetch(SOURCE);
  if (!response.ok) {
    throw new Error(`Epic's list: HTTP ${String(response.status)}`);
  }
  return response.text();
}

const bundle = JSON.parse(await load()) as { timestamp?: string; entry: { resource: Entry }[] };
const all = bundle.entry.map((e) => e.resource);
const endpoints = new Map(all.filter((r) => r.resourceType === 'Endpoint').map((r) => [r.id, r]));
const organizations = all.filter((r) => r.resourceType === 'Organization');
const locations = Map.groupBy(
  organizations.filter((o) => o.partOf),
  (o) => idOf(o.partOf?.reference),
);

const systems = organizations
  .filter((o) => !o.partOf)
  .flatMap((brand) => {
    const name = clean(brand.name);
    const endpoint = endpoints.get(idOf(brand.endpoint?.[0]?.reference));
    const url = typeof endpoint?.address === 'string' ? endpoint.address.replace(/\/+$/, '') : '';
    if (!name || endpoint?.status !== 'active' || !/^https:\/\/.+\/R4$/i.test(url)) {
      return [];
    }
    const places = locations.get(brand.id) ?? [];
    const addresses = [brand, ...places].flatMap((o) =>
      Array.isArray(o.address) ? o.address : [],
    );
    return [
      {
        id: brand.id,
        name,
        url,
        states: sorted(addresses.map((a) => clean(a.state))).filter((s) => /^[A-Z]{2}$/.test(s)),
        hospitals: sorted(places.map((p) => clean(p.name)).filter((n) => HOSPITAL.test(n))).filter(
          (n) => n.toLowerCase() !== name.toLowerCase(),
        ),
        cities: sorted(addresses.map((a) => titleCase(clean(a.city)))),
      },
    ];
  })
  .sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id));

if (systems.length < AT_LEAST) {
  throw new Error(`Only ${String(systems.length)} health systems found; nothing was changed.`);
}
// One line each, so a change to the list is easy to look over.
await writeFile(
  TARGET,
  `{"updated":${JSON.stringify(bundle.timestamp?.slice(0, 10) ?? '')},"systems":[\n${systems
    .map((s) => JSON.stringify(s))
    .join(',\n')}\n]}\n`,
);
console.log(`${String(systems.length)} health systems saved.`);
