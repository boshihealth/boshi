/**
 * The items in sets of the same thing. Only a set in which every item matches every other counts:
 * if A could be B or C, but those two differ, all three stay on their own.
 */
export function surelySame<T>(items: readonly T[], same: (a: T, b: T) => boolean): T[][] {
  const matches = items.map(() => new Set<number>());
  for (const [i, a] of items.entries()) {
    for (const [j, b] of items.entries()) {
      if (j > i && same(a, b)) {
        matches[i]?.add(j);
        matches[j]?.add(i);
      }
    }
  }
  const done = new Set<number>();
  return items.flatMap((item, i): T[][] => {
    if (done.has(i)) {
      return [];
    }
    const set = [i, ...(matches[i] ?? [])];
    const sure = set.every(
      (n) => matches[n]?.size === set.length - 1 && set.every((m) => m === n || matches[n]?.has(m)),
    );
    if (!sure) {
      return [[item]];
    }
    set.forEach((n) => done.add(n));
    return [items.filter((_, n) => set.includes(n))];
  });
}
