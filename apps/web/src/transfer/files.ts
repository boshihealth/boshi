import type { MedplumClient } from '@medplum/core';

/**
 * Whether a file link leads to this server's own storage. Files are fetched with the signed-in
 * login, so a link to anywhere else (an imported record can hold one) must never be fetched.
 */
export function isOwnFile(medplum: MedplumClient, url: string): boolean {
  try {
    const base = new URL(medplum.getBaseUrl(), window.location.origin);
    const { origin } = new URL(url, base);
    return origin === base.origin || origin === window.location.origin;
  } catch {
    return false;
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  // In pieces: a whole scan at once is too many arguments for one call.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBlob(data: string, contentType: string): Blob {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: contentType });
}

/** Saves text as a file on this device. */
export function saveFile(text: string, name: string, contentType: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: contentType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Later, not now: Safari can still be reading it.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

export function chunks<T>(list: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );
}

/** Runs `work` for each item, a few at a time, so a small home server isn't flooded. */
export async function inTurns<T>(list: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        await work(item);
      }
    }),
  );
}
