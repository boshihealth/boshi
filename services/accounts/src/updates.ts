import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILE = 'updates.json';
const DAY_MS = 24 * 60 * 60_000;
/** After GitHub couldn't be reached, the next look waits this long. */
const RETRY_MS = 4 * 60 * 60_000;
/** Pressing "Check for updates" again within a minute gives the same answer. */
const SAME_ANSWER_MS = 60_000;
const MAX_NOTES = 4000;
/** How many versions' release notes to show. */
const MAX_RELEASES = 10;
const MAX_ANSWER_BYTES = 1024 * 1024;

export interface Release {
  /** Like "1.4.0". */
  version: string;
  /** What's new, as its author typed it. Untrusted: only ever shown as plain text. */
  notes: string;
  url: string;
  /** ISO date-time. */
  publishedAt?: string;
}

interface Saved {
  /** When GitHub was last asked, and when it last answered (ms). */
  triedAt: number;
  answeredAt?: number;
  /** The latest releases, newest version first. */
  releases?: Release[];
}

/** For household admins, in Settings. */
export interface UpdateStatus {
  /** False when whoever runs the server turned the check off (BOSHI_UPDATE_CHECK=off). */
  enabled: boolean;
  current: string;
  /** ISO date-time of GitHub's last answer. */
  checkedAt?: string;
  /** Only there if it is newer than `current`. */
  newer?: Release;
  /** The latest releases with their notes, newest version first. Empty until there is one. */
  releases: Release[];
}

export interface UpdateCheckOptions {
  /** Where the last answer is kept, so a restart doesn't ask again. */
  dataDir: string;
  enabled: boolean;
  currentVersion: string;
  /** Like https://api.github.com/repos/boshihealth/boshi/releases */
  releasesUrl: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * Looks on GitHub for a newer release of Boshi, about once a day (ADR-025). The server asks, never
 * people's phones, and the request says nothing about the household or the server. When there is no
 * release or no internet, it stays quiet.
 */
export class UpdateCheck {
  private readonly options: UpdateCheckOptions;
  private readonly now: () => number;
  private saved: Saved | undefined;
  private looking: Promise<boolean> | undefined;

  constructor(options: UpdateCheckOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  async status(): Promise<UpdateStatus> {
    const { enabled, currentVersion: current } = this.options;
    if (!enabled) {
      return { enabled, current, releases: [] };
    }
    const { answeredAt, releases = [] } = await this.load();
    const [latest] = releases;
    return {
      enabled,
      current,
      ...(answeredAt === undefined ? {} : { checkedAt: new Date(answeredAt).toISOString() }),
      ...(latest && isNewer(latest.version, current) ? { newer: latest } : {}),
      releases,
    };
  }

  /** Looks if the last look was a day ago. */
  async checkDue(): Promise<void> {
    if (!this.options.enabled) {
      return;
    }
    const { triedAt, answeredAt } = await this.load();
    const wait = triedAt === answeredAt ? DAY_MS : RETRY_MS;
    if (this.now() - triedAt >= wait) {
      await this.look();
    }
  }

  /** Looks now, for "Check for updates". `reached` is false when GitHub didn't answer. */
  async checkNow(): Promise<UpdateStatus & { reached: boolean }> {
    if (!this.options.enabled) {
      return { ...(await this.status()), reached: false };
    }
    const { answeredAt = -Infinity } = await this.load();
    const reached = this.now() - answeredAt < SAME_ANSWER_MS || (await this.look());
    return { ...(await this.status()), reached };
  }

  /** One request at a time, shared by everyone who is waiting. */
  private look(): Promise<boolean> {
    this.looking ??= this.ask().finally(() => {
      this.looking = undefined;
    });
    return this.looking;
  }

  private async ask(): Promise<boolean> {
    const triedAt = this.now();
    let problem: string;
    try {
      const response = await (this.options.fetch ?? fetch)(
        `${this.options.releasesUrl.replace(/\/$/, '')}?per_page=30`,
        {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'update-check' },
          signal: AbortSignal.timeout(20_000),
        },
      );
      const releases = response.ok ? parseReleases(await readLimited(response)) : undefined;
      if (releases) {
        await this.save({ triedAt, answeredAt: triedAt, releases });
        return true;
      }
      problem = response.ok
        ? 'an answer it does not understand'
        : `HTTP ${String(response.status)}`;
    } catch {
      problem = 'no answer';
    }
    this.options.log?.(`update check: ${problem}; trying again later`);
    await this.save({ ...(await this.load()), triedAt });
    return false;
  }

  private async load(): Promise<Saved> {
    this.saved ??= await readSaved(join(this.options.dataDir, FILE));
    return this.saved;
  }

  private async save(saved: Saved): Promise<void> {
    this.saved = saved;
    await mkdir(this.options.dataDir, { recursive: true, mode: 0o700 });
    // Write beside the file, then swap: a crash part-way never leaves a half-written file.
    const file = join(this.options.dataDir, FILE);
    await writeFile(`${file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }
}

/** Is version `a` newer than `b`? Both like "1.4.0". */
export function isNewer(a: string, b: string): boolean {
  const [left, right] = [a, b].map((v) => v.split('.').map(Number));
  for (const i of [0, 1, 2]) {
    const difference = (left?.[i] ?? 0) - (right?.[i] ?? 0);
    if (difference !== 0) {
      return difference > 0;
    }
  }
  return false;
}

/** The releases in GitHub's answer, newest version first. Undefined if it isn't a list. */
function parseReleases(text: string): Release[] | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    return undefined;
  }
  return Array.isArray(answer)
    ? answer
        .map(parseRelease)
        .filter((release) => release !== undefined)
        .sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1))
        .slice(0, MAX_RELEASES)
    : undefined;
}

/** Takes only what is shown, and only in the form expected. Leaves out drafts and pre-releases. */
function parseRelease(answer: unknown): Release | undefined {
  if (typeof answer !== 'object' || answer === null) {
    return undefined;
  }
  const { tag_name, body, published_at, draft, prerelease } = answer as Record<string, unknown>;
  const version =
    typeof tag_name === 'string' ? /^v(\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec(tag_name)?.[1] : undefined;
  if (!version || draft === true || prerelease === true) {
    return undefined;
  }
  const published = typeof published_at === 'string' ? Date.parse(published_at) : NaN;
  return {
    version,
    notes: typeof body === 'string' ? tidy(body) : '',
    // Made here, not taken from the answer, so it can't lead anywhere else.
    url: `https://github.com/boshihealth/boshi/releases/tag/v${version}`,
    ...(Number.isNaN(published) ? {} : { publishedAt: new Date(published).toISOString() }),
  };
}

/** Plain lines of text: no control or direction-changing characters, and not too long. */
function tidy(notes: string): string {
  const text = notes
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{C}\n\t]/gu, '')
    .trim();
  return text.length > MAX_NOTES ? `${text.slice(0, MAX_NOTES).trimEnd()}…` : text;
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) {
      throw new Error('The answer is too long.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The last answer. A file that can't be read just means looking again. */
async function readSaved(file: string): Promise<Saved> {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as Saved;
    return typeof saved.triedAt === 'number' ? saved : { triedAt: 0 };
  } catch {
    return { triedAt: 0 };
  }
}
