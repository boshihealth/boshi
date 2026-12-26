import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { PortalKey } from './smart.ts';
import type { SyncResult } from './sync.ts';

/** The connector's own Medplum login in one household, limited to health records. */
export interface HouseholdLogin {
  clientId: string;
  clientSecret: string;
}

/** One member's connection to one portal. */
export interface Connection {
  id: string;
  householdId: string;
  /** The member's Patient id in Boshi. */
  memberId: string;
  /** The portal's FHIR address. */
  fhirUrl: string;
  /** The health system chosen. Missing on the test portal. */
  portalName?: string;
  /** Who the portal says these records belong to. */
  portalPatientId: string;
  portalPatientName?: string;
  /** What the portal allowed, as it reported it. */
  scope?: string;
  accessToken: string;
  /** ISO date-time. */
  accessTokenExpiresAt: string;
  refreshToken?: string;
  /** Gets new access tokens without a new sign-in. Missing when the portal didn't allow it. */
  key?: PortalKey;
  /** The portal stopped accepting the key, so someone has to sign in again. */
  signInEnded?: true;
  /** An admin turned nightly updates off. */
  nightly?: false;
  connectedAt: string;
  /**
   * When an admin first chose to bring this person's records in. From then on they come in after
   * every portal sign-in. Records from a portal can't be removed, so the first time always asks.
   */
  approvedAt?: string;
  /** The last time records were brought in, all the way through. */
  lastSync?: SyncResult & { at: string };
}

export interface StoreData {
  logins: Record<string, HouseholdLogin>;
  connections: Connection[];
  /**
   * Whose portal records are made up (Epic's test portal) and whose are real, by member. Kept after
   * disconnecting, since the records stay: the two must never mix in one person.
   */
  recordKinds?: Record<string, RecordKind>;
}

export type RecordKind = 'test' | 'real';

export class StoreError extends Error {}

const FILE = 'connections.enc';
/** Also authenticated by the encryption, so a file in another format can't be passed off as this one. */
const FORMAT = 'boshi-connector-v1';

/**
 * The portal tokens and household logins, in one file encrypted with AES-256-GCM. It is kept apart
 * from Medplum's database, so neither a database backup nor anyone who can read records gets them.
 * The data is small and one process owns the file, so it is held in memory and rewritten whole.
 */
export class Store {
  private readonly dir: string;
  private readonly key: Buffer;
  private data: StoreData;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(dir: string, key: Buffer, data: StoreData) {
    this.dir = dir;
    this.key = key;
    this.data = data;
  }

  /** Reads the file, or starts empty. Throws rather than replace a file it can't read. */
  static async open(dir: string, key: Buffer): Promise<Store> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    let text: string | undefined;
    try {
      text = await readFile(join(dir, FILE), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
    return new Store(dir, key, text ? decrypt(text, key) : { logins: {}, connections: [] });
  }

  read(): Readonly<StoreData> {
    return this.data;
  }

  /** Changes the data and saves it, one change at a time. A failed save leaves the data as it was. */
  update(change: (data: StoreData) => void): Promise<void> {
    const run = this.queue.then(async () => {
      const next = structuredClone(this.data);
      change(next);
      await this.save(next);
      this.data = next;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async save(data: StoreData): Promise<void> {
    // Write beside the file, then swap: a crash part-way never leaves a half-written file.
    const temporary = join(this.dir, `${FILE}.tmp`);
    const file = await open(temporary, 'w', 0o600);
    try {
      await file.writeFile(encrypt(data, this.key));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, join(this.dir, FILE));
  }
}

function encrypt(data: StoreData, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(FORMAT));
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return JSON.stringify({
    format: FORMAT,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: body.toString('base64'),
  });
}

function decrypt(text: string, key: Buffer): StoreData {
  try {
    const file = JSON.parse(text) as { iv: string; tag: string; data: string };
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'base64'), {
      authTagLength: 16,
    })
      .setAAD(Buffer.from(FORMAT))
      .setAuthTag(Buffer.from(file.tag, 'base64'));
    const body = Buffer.concat([
      decipher.update(Buffer.from(file.data, 'base64')),
      decipher.final(),
    ]);
    return JSON.parse(body.toString('utf8')) as StoreData;
  } catch {
    throw new StoreError(
      'The saved portal connections could not be read. BOSHI_CONNECTOR_KEY is not the key they were saved with, or the file is damaged.',
    );
  }
}
