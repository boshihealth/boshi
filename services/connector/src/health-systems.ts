import { readFile } from 'node:fs/promises';

/** A health system on Epic, from Epic's public list (scripts/update-health-systems.ts). */
export interface HealthSystem {
  id: string;
  name: string;
  /** Its FHIR address. Several health systems can share one. */
  url: string;
  states: string[];
  hospitals: string[];
  cities: string[];
}

/** What the web app shows for one. */
export interface HealthSystemMatch {
  id: string;
  name: string;
  states: string[];
  /** The hospital or city that matched, when the name itself didn't. */
  match?: string;
}

const MOST_RESULTS = 20;

/** Lower case, without accents or punctuation: "St. Mary's" and "st marys" are the same. */
const words = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/[\p{M}'’.]/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Every word typed starts a word of the text. */
const has = (text: string[], typed: string[]) =>
  typed.every((word) => text.some((w) => w.startsWith(word)));

export class HealthSystems {
  private readonly systems: {
    system: HealthSystem;
    name: string[];
    places: { label: string; words: string[] }[];
  }[];

  constructor(systems: HealthSystem[]) {
    this.systems = systems.map((system) => {
      const name = words(system.name);
      return {
        system,
        name,
        places: [...system.hospitals, ...system.cities].map((label) => ({
          label,
          // With the name, so "providence portland" finds Providence by one of its cities.
          words: [...words(label), ...name],
        })),
      };
    });
  }

  /** Reads the list that comes with Boshi. */
  static async load(): Promise<HealthSystems> {
    const text = await readFile(new URL('./health-systems.json', import.meta.url), 'utf8');
    return new HealthSystems((JSON.parse(text) as { systems: HealthSystem[] }).systems);
  }

  get(id: string): HealthSystem | undefined {
    return this.systems.find((s) => s.system.id === id)?.system;
  }

  /** Best first: names that start with what was typed, other names, then hospitals and cities. */
  search(typedText: string): HealthSystemMatch[] {
    const typed = words(typedText);
    if (typed.join('').length < 2) {
      return [];
    }
    const found: { rank: number; result: HealthSystemMatch }[] = [];
    for (const { system, name, places } of this.systems) {
      const { id, states } = system;
      if (has(name, typed)) {
        const rank = name.join(' ').startsWith(typed.join(' ')) ? 0 : 1;
        found.push({ rank, result: { id, name: system.name, states } });
        continue;
      }
      const place = places.find((p) => has(p.words, typed));
      if (place) {
        found.push({ rank: 2, result: { id, name: system.name, states, match: place.label } });
      }
    }
    return found
      .sort((a, b) => a.rank - b.rank || a.result.name.localeCompare(b.result.name, 'en'))
      .slice(0, MOST_RESULTS)
      .map((f) => f.result);
  }
}
