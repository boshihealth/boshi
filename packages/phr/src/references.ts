import type { Reference } from '@medplum/fhirtypes';
import type { SourceEntry } from './parse.ts';

/** Calls `visit` for every Reference inside `value` (any depth, contained resources included). */
export function forEachReference(value: unknown, visit: (ref: Reference) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      forEachReference(item, visit);
    }
    return;
  }
  if (typeof value !== 'object' || value === null) {
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.reference === 'string') {
    visit(record);
  }
  for (const child of Object.values(record)) {
    forEachReference(child, visit);
  }
}

/** Finds which entry of a file a reference points to: by `fullUrl`, `Type/id` or an absolute URL ending in it. */
export class EntryIndex {
  private readonly byKey = new Map<string, SourceEntry>();

  constructor(entries: SourceEntry[]) {
    for (const entry of entries) {
      const { resource } = entry;
      if (resource.id) {
        this.byKey.set(`${resource.resourceType}/${resource.id}`, entry);
      }
    }
    // fullUrls win over Type/id: they are what the file itself uses.
    for (const entry of entries) {
      if (entry.fullUrl) {
        this.byKey.set(entry.fullUrl, entry);
      }
    }
  }

  find(reference: string | undefined): SourceEntry | undefined {
    if (!reference || reference.startsWith('#')) {
      return undefined;
    }
    const direct = this.byKey.get(reference);
    if (direct) {
      return direct;
    }
    // Drop a version ("…/_history/2") and any query, then try the last two path segments.
    const path = reference.split(/[?#]/)[0]?.replace(/\/_history\/[^/]+$/, '') ?? '';
    const exact = this.byKey.get(path);
    if (exact) {
      return exact;
    }
    const match = /([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})$/.exec(path);
    return match ? this.byKey.get(`${match[1] ?? ''}/${match[2] ?? ''}`) : undefined;
  }
}

/** The resource type a reference names (from `Type/id` or a URL ending in it), if it says. */
export function referencedType(ref: Reference): string | undefined {
  if (ref.type) {
    return ref.type;
  }
  const path = ref.reference?.split(/[?#]/)[0]?.replace(/\/_history\/[^/]+$/, '') ?? '';
  return /([A-Z][A-Za-z]+)\/[A-Za-z0-9\-.]{1,64}$/.exec(path)?.[1];
}
