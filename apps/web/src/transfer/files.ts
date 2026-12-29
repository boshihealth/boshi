import type { MedplumClient } from '@medplum/core';

/** The path of a link Medplum signed: a file and its version. */
const SIGNED_PATH = /^\/storage\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/i;

/**
 * Where to read a file kept on this server, or undefined for a link to anywhere else. Medplum
 * signs links for the server's main address, but Boshi can be open at another (at home without a
 * VPN), so those are asked for here instead. Files are fetched with the signed-in login, and an
 * imported record can hold any link, so the answer is always this server.
 */
export function ownFileUrl(medplum: MedplumClient, url: string): string | undefined {
  try {
    const base = new URL(medplum.getBaseUrl(), window.location.origin);
    const { origin, pathname, search, searchParams } = new URL(url, base);
    if (origin === base.origin || origin === window.location.origin) {
      return url;
    }
    return SIGNED_PATH.test(pathname) && searchParams.has('Signature')
      ? `${base.origin}${pathname}${search}`
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads a stored file. Medplum's own `download` hands back an error page as if it were the file, so
 * a failed read could be shown, or exported, in the file's place; this throws instead.
 */
export async function downloadFile(medplum: MedplumClient, url: string): Promise<Blob> {
  const own = ownFileUrl(medplum, url);
  if (!own) {
    throw new Error('The file is kept on another website.');
  }
  const response = await medplum.downloadResponse(own);
  if (!response.ok) {
    throw new Error(`The file could not be read (${String(response.status)}).`);
  }
  return response.blob();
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
