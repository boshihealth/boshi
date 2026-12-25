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

/**
 * Reads a stored file. Medplum's own `download` hands back an error page as if it were the file, so
 * a failed read could be shown, or exported, in the file's place; this throws instead.
 */
export async function downloadFile(medplum: MedplumClient, url: string): Promise<Blob> {
  const response = await medplum.downloadResponse(url);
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
