import { NPI_SYSTEM } from '@boshi/fhir-model';
import { surelySame } from '../member/surely-same.ts';
import { parsePersonName, type Provider, type ProviderDetails } from './providers.ts';

/*
 * One doctor can have several Practitioner records: a portal keeps one for each clinic or system
 * they work in, and the family may have typed them in too. They are shown as one (ADR-017).
 *
 * Worked out each time, and strict: two people with one name must not become one, so anything that
 * speaks against it, or could mean either of two others, leaves them apart.
 */

/** Text to compare: no accents, dots or capitals. */
const plain = (text: string | undefined) =>
  (text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ.']/g, '')
    .toLowerCase()
    .split(/[\s,-]+/)
    .filter(Boolean);

const GENERATION = /^(jr|sr|ii|iii|iv)$/;

interface PersonName {
  family: string;
  first: string;
  middle: string | undefined;
  generation: string;
  /** e.g. md, np. */
  titles: string[];
}

/** Undefined without both a first and a last name: "Dr. Lee" could be anyone. */
function nameOf({ practitioner, name }: Provider): PersonName | undefined {
  const given = practitioner.name?.[0];
  const parts = given?.family && given.given?.length ? given : parsePersonName(name);
  const family = plain(parts.family).join(' ');
  const [first, middle] = plain(parts.given?.join(' '));
  // An initial isn't enough to go by.
  if (!family || !first || first.length < 2) {
    return undefined;
  }
  const suffixes = plain(parts.suffix?.join(' '));
  return {
    family,
    first,
    middle,
    generation: suffixes.find((s) => GENERATION.test(s)) ?? '',
    titles: suffixes.filter((s) => !GENERATION.test(s)),
  };
}

function sameName(a: Provider, b: Provider): boolean {
  const one = nameOf(a);
  const other = nameOf(b);
  return (
    !!one &&
    !!other &&
    one.family === other.family &&
    one.first === other.first &&
    one.generation === other.generation &&
    // "Elena M. Lin" may be "Elena Maria Lin", or "Elena Lin".
    (!one.middle || !other.middle || one.middle.startsWith(other.middle.charAt(0))) &&
    (one.titles.length === 0 ||
      other.titles.length === 0 ||
      one.titles.some((t) => other.titles.includes(t)))
  );
}

const npiOf = ({ practitioner }: Provider) =>
  practitioner.identifier?.find((i) => i.system === NPI_SYSTEM)?.value?.trim();

const same = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && plain(a).join(' ') === plain(b).join(' ');
const samePhone = (a: Provider, b: Provider) => {
  const [one, other] = [a, b].map((p) => p.phone?.replace(/\D/g, '').slice(-10) ?? '');
  return !!one && one.length === 10 && one === other;
};

export function isSameProvider(a: Provider, b: Provider): boolean {
  // Two the family typed in are two: they can remove one.
  if (a.manual && b.manual) {
    return false;
  }
  const npis = [npiOf(a), npiOf(b)];
  if (npis[0] && npis[1]) {
    return npis[0] === npis[1];
  }
  if (!sameName(a, b)) {
    return false;
  }
  if (samePhone(a, b) || same(a.specialty, b.specialty)) {
    return true;
  }
  return a.practitioner.meta?.source === b.practitioner.meta?.source
    ? !a.specialty || !b.specialty
    : // Two sources: a name alone isn't enough.
      same(a.clinic, b.clinic);
}

const FIELDS = ['specialty', 'clinic', 'address', 'phone'] as const;
const known = (p: Provider) => FIELDS.filter((f) => p[f]).length;

const PLACE = ['clinic', 'address', 'phone'] as const;

/** The first one's details, with what is missing from the others: never one clinic's address with another's name. */
function filled(main: Provider, others: Provider[]): ProviderDetails {
  const placeless = PLACE.every((f) => !main[f]);
  const place = placeless
    ? others.find((p) => PLACE.some((f) => p[f]))
    : others.find((p) => same(p.clinic, main.clinic));
  return {
    specialty: main.specialty ?? others.find((p) => p.specialty)?.specialty,
    clinic: main.clinic ?? place?.clinic,
    address: main.address ?? place?.address,
    phone: main.phone ?? place?.phone,
  };
}

/** Each person once, with what all of their records say. */
export function onePerPerson(providers: readonly Provider[]): Provider[] {
  return surelySame(providers, isSameProvider).map((set) => {
    // First the one the family can edit or has added to, then the one that says the most.
    const familys = (p: Provider) =>
      p.manual ? 2 : Object.values(p.overlay?.family ?? {}).some(Boolean) ? 1 : 0;
    const [main, ...others] = [...set].sort(
      (a, b) => familys(b) - familys(a) || known(b) - known(a) || (a.id < b.id ? -1 : 1),
    );
    if (!main) {
      throw new Error('Nobody.');
    }
    if (others.length === 0) {
      return main;
    }
    const details = filled(main, others);
    const { overlay } = main;
    return {
      ...main,
      ...details,
      otherIds: others.map((p) => p.id),
      // What another record adds counts as the portal's, so saving the form doesn't make it the
      // family's own.
      overlay: overlay && {
        ...overlay,
        portal: Object.fromEntries(
          FIELDS.map((f) => [f, overlay.portal[f] ?? (overlay.family[f] ? undefined : details[f])]),
        ),
      },
    };
  });
}
