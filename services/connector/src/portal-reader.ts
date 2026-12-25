import type { Binary, Bundle, Resource } from '@medplum/fhirtypes';
import { setTimeout as delay } from 'node:timers/promises';

const TIMEOUT_MS = 60_000;
const TRIES = 4;
const MAX_WAIT_MS = 30_000;
/** Stops a portal that keeps handing out "next" pages. */
const MAX_PAGES = 200;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** A read that didn't work. `reason` is safe to log. */
export class ReadError extends Error {
  readonly reason: string;
  /** Trying again later may work. */
  readonly temporary: boolean;
  constructor(reason: string, temporary: boolean) {
    super(`Portal read: ${reason}`);
    this.reason = reason;
    this.temporary = temporary;
  }
}

/** The portal no longer accepts the sign-in. */
export class SignInEndedError extends Error {}

export interface PortalFile {
  data: Uint8Array<ArrayBuffer>;
  contentType: string | undefined;
}

export interface PortalReaderOptions {
  fhirUrl: string;
  accessToken: string;
  fetch?: typeof fetch;
  /** Stops everything, e.g. when the family disconnects the portal. */
  signal?: AbortSignal;
  wait?: (ms: number) => Promise<unknown>;
}

/**
 * Reads from one portal with one person's sign-in. The token only ever goes to addresses under the
 * portal's own FHIR address, whatever its records or page links say.
 */
export class PortalReader {
  private readonly base: URL;
  private readonly accessToken: string;
  private readonly fetchFn: typeof fetch;
  private readonly signal: AbortSignal | undefined;
  private readonly wait: (ms: number) => Promise<unknown>;

  constructor(options: PortalReaderOptions) {
    this.base = new URL(`${options.fhirUrl.replace(/\/+$/, '')}/`);
    this.accessToken = options.accessToken;
    this.fetchFn = options.fetch ?? fetch;
    this.signal = options.signal;
    this.wait = options.wait ?? delay;
  }

  /**
   * Every record a search finds, page by page. Pages read before one fails are handed to `onPage`
   * all the same, so a problem on page 9 doesn't lose the first eight.
   */
  async search(
    type: string,
    params: Record<string, string>,
    onPage: (records: Resource[]) => void,
  ): Promise<void> {
    const first = new URL(type, this.base);
    first.search = new URLSearchParams(params).toString();
    const seen = new Set<string>();
    let next: string | undefined = first.href;
    while (next) {
      if (seen.has(next) || seen.size >= MAX_PAGES) {
        throw new ReadError('too many pages', false);
      }
      seen.add(next);
      const bundle: Partial<Bundle> = await this.json(next);
      if (bundle.resourceType !== 'Bundle') {
        throw new ReadError('unexpected answer', false);
      }
      onPage(
        (bundle.entry ?? []).flatMap((e) =>
          e.resource?.resourceType === type ? [e.resource] : [],
        ),
      );
      next = bundle.link?.find((l) => l.relation === 'next')?.url;
    }
  }

  /** One record, e.g. "Practitioner/abc". */
  async read(reference: string): Promise<Resource> {
    const resource = await this.json<Partial<Resource>>(reference);
    if (!reference.startsWith(`${resource.resourceType ?? '?'}/`)) {
      throw new ReadError('unexpected answer', false);
    }
    return resource as Resource;
  }

  /** The file behind a document, or undefined if the address isn't one of this portal's files. */
  async file(url: string, contentType: string | undefined): Promise<PortalFile | undefined> {
    const path = this.within(url)?.pathname.slice(this.base.pathname.length);
    if (!path || !/^Binary\/[^/]+$/.test(path)) {
      return undefined;
    }
    const response = await this.get(url, contentType ?? '*/*');
    const type = response.headers.get('content-type')?.split(';')[0]?.trim();
    const data = await readUpTo(response, MAX_FILE_BYTES);
    if (type === 'application/fhir+json' || type === 'application/json') {
      // Some servers wrap the file in a Binary record, whatever was asked for.
      const binary = parse(data) as Partial<Binary> | undefined;
      if (binary?.resourceType === 'Binary') {
        return {
          data: Uint8Array.from(Buffer.from(binary.data ?? '', 'base64')),
          contentType: contentType ?? binary.contentType,
        };
      }
      if ((binary as { resourceType?: string } | undefined)?.resourceType) {
        throw new ReadError('unexpected answer', false);
      }
    }
    return { data, contentType: contentType ?? type };
  }

  /** "Type/id" when a reference points to a record in this portal. */
  localReference(reference: string | undefined): string | undefined {
    const path =
      reference && !/^(#|urn:)/.test(reference)
        ? this.within(reference)?.pathname.slice(this.base.pathname.length)
        : undefined;
    return path && /^([A-Z][A-Za-z]+\/[A-Za-z0-9\-.]+)(\/_history\/[^/]+)?$/.exec(path)?.[1];
  }

  /** The full address of something in this portal, or undefined if it is somewhere else. */
  within(url: string): URL | undefined {
    const full = URL.canParse(url, this.base) ? new URL(url, this.base) : undefined;
    return full?.origin === this.base.origin && full.pathname.startsWith(this.base.pathname)
      ? full
      : undefined;
  }

  private async json<T extends object>(url: string): Promise<T> {
    const response = await this.get(url, 'application/fhir+json');
    const body = parse(await readUpTo(response, MAX_FILE_BYTES));
    if (typeof body !== 'object' || body === null) {
      throw new ReadError('unreadable answer', true);
    }
    return body as T;
  }

  private async get(url: string, accept: string): Promise<Response> {
    const full = this.within(url);
    if (!full) {
      throw new ReadError('address outside the portal', false);
    }
    for (let attempt = 1; ; attempt += 1) {
      this.signal?.throwIfAborted();
      let response: Response | undefined;
      try {
        const timeout = AbortSignal.timeout(TIMEOUT_MS);
        response = await this.fetchFn(full, {
          headers: { authorization: `Bearer ${this.accessToken}`, accept },
          redirect: 'error',
          signal: this.signal ? AbortSignal.any([this.signal, timeout]) : timeout,
        });
      } catch {
        this.signal?.throwIfAborted();
      }
      if (response?.ok) {
        return response;
      }
      if (response?.status === 401) {
        throw new SignInEndedError();
      }
      const busy = !response || response.status === 429 || response.status >= 500;
      if (!busy || attempt === TRIES) {
        throw new ReadError(response ? `HTTP ${String(response.status)}` : 'no answer', busy);
      }
      // Wait as long as the portal asks (in seconds), within reason; else 1, 2, then 4 seconds.
      const asked = Number(response?.headers.get('retry-after') ?? NaN) * 1000;
      await response?.body?.cancel();
      await this.wait(Math.min(asked > 0 ? asked : 500 * 2 ** attempt, MAX_WAIT_MS));
    }
  }
}

async function readUpTo(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > limit) {
        throw new ReadError('too large', false);
      }
      chunks.push(chunk);
    }
  } catch (err) {
    throw err instanceof ReadError ? err : new ReadError('connection lost', true);
  }
  return Uint8Array.from(Buffer.concat(chunks));
}

function parse(data: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(data)) as unknown;
  } catch {
    return undefined;
  }
}
