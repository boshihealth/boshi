import { describe, expect, it } from 'vitest';
import { HealthSystems, type HealthSystem } from './health-systems.ts';

const system = (id: string, name: string, extra: Partial<HealthSystem> = {}): HealthSystem => ({
  id,
  name,
  url: `https://${id}.test/R4`,
  states: ['WA'],
  hospitals: [],
  cities: [],
  ...extra,
});

describe('HealthSystems', () => {
  const list = new HealthSystems([
    system('a', 'Great Valley Health', { cities: ['Portland'] }),
    system('b', 'Valley Medical'),
    system('c', 'Northwest Care', { hospitals: ['St. Mary’s Hospital'], cities: ['Valley Falls'] }),
  ]);
  const ids = (text: string) => list.search(text).map((s) => s.id);

  it('puts names that start with what was typed first, then other names, then places', () => {
    expect(ids('valley')).toEqual(['b', 'a', 'c']);
    expect(list.search('valley')[2]?.match).toBe('Valley Falls');
  });

  it('ignores capitals, punctuation and unfinished words, and needs every word', () => {
    expect(ids('ST MARYS hosp')).toEqual(['c']);
    expect(ids('great portl')).toEqual(['a']);
    expect(ids('great marys')).toEqual([]);
  });

  it('waits for two letters', () => {
    expect(ids(' v ')).toEqual([]);
  });

  it('reads the list that comes with Boshi', async () => {
    const real = await HealthSystems.load();
    const [mayo] = real.search('mayo clinic');
    expect(mayo?.name).toBe('Mayo Clinic');
    expect(real.get(mayo?.id ?? '')?.url).toMatch(/^https:\/\/.+\/R4$/);
  });
});
