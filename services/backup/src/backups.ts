import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { WORDS } from './words.ts';

/** What went wrong, in words for the person using Boshi. */
export class BackupError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** How the newest backup stands. */
export type BackupState =
  | { state: 'none' | 'making' | 'failed' }
  | {
      state: 'ready';
      /** The file's name, e.g. boshi-backup-20260101-000000.tar. */
      file: string;
      /** In bytes. */
      size: number;
      /** ISO date-time after which it is deleted from the server. */
      until: string;
    };

export type BackupStatus = BackupState & {
  /** When the backup passphrase was chosen (ISO date-time); missing until then. */
  passphraseSetAt?: string;
};

const MIN_PASSPHRASE = 16;
const MAX_PASSPHRASE = 500;
/** 8 of 2048 words can be picked in 2^88 ways, and each guess at a backup is slow. */
const SUGGESTED_WORDS = 8;

export interface BackupsOptions {
  /** Whether this access token belongs to the person who runs the server. Throws BackupError. */
  runsServer: (token: string) => Promise<boolean>;
  /** When the passphrase was set, if it was. */
  passphraseSetAt: () => Promise<string | undefined>;
  /** Returns false if `current` is wrong. It is only looked at once a passphrase is set. */
  setPassphrase: (passphrase: string, current: string) => Promise<boolean>;
  /** Makes `<name>.tar` in the work folder; returns its size. */
  make: (name: string) => Promise<number>;
  /** Deletes everything in the work folder. */
  clear: () => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

const KEEP_MS = 60 * 60_000;
const TICKET_MS = 10 * 60_000;

const busy = () =>
  new BackupError(
    409,
    'busy',
    'Boshi is still busy with a backup. Please try again in a few minutes.',
  );

const sha256 = (text: string) => createHash('sha256').update(text).digest();

/** boshi-backup-<date>-<time>, as deploy/scripts/backup.sh names them. */
const nameFor = (at: number) =>
  `boshi-backup-${new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;

/**
 * Makes one backup at a time and keeps it for an hour, to be downloaded. A backup covers every
 * household on the server, so only the person who runs the server may ask for one.
 */
export class Backups {
  private readonly options: BackupsOptions;
  private readonly now: () => number;
  private current: BackupState = { state: 'none' };
  private settingPassphrase = false;
  private ticket: { hash: Buffer; expiresAt: number } | undefined;

  constructor(options: BackupsOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  async status(token: string): Promise<BackupStatus> {
    await this.authorize(token);
    return this.describe();
  }

  /** Starts making a backup, and returns at once. Asking again while it runs changes nothing. */
  async start(token: string): Promise<BackupStatus> {
    await this.authorize(token);
    if (!(await this.options.passphraseSetAt())) {
      throw new BackupError(409, 'no_passphrase', 'Choose a backup passphrase first.');
    }
    if (this.settingPassphrase) {
      throw busy();
    }
    // No waiting between this check and the change, so two requests can't both start one.
    if (this.current.state !== 'making') {
      this.current = { state: 'making' };
      this.ticket = undefined;
      void this.make();
    }
    return this.describe();
  }

  /** A passphrase of random words, for people who don't want to think of one. */
  async suggestPassphrase(token: string): Promise<string> {
    await this.authorize(token);
    return Array.from({ length: SUGGESTED_WORDS }, () => WORDS[randomInt(WORDS.length)]).join('-');
  }

  /**
   * Sets the passphrase for later backups. Changing it takes the current one: otherwise someone
   * using a signed-in phone could choose their own, download a backup and open it.
   */
  async setPassphrase(token: string, passphrase: string, current: string): Promise<BackupStatus> {
    await this.authorize(token);
    if (passphrase.length < MIN_PASSPHRASE || passphrase.length > MAX_PASSPHRASE) {
      throw new BackupError(
        400,
        'bad_passphrase',
        `Use at least ${String(MIN_PASSPHRASE)} characters.`,
      );
    }
    // Typed into a terminal to restore, so it must fit on one line.
    if (/\p{Cc}/u.test(passphrase + current)) {
      throw new BackupError(400, 'bad_passphrase', 'Use letters, digits, spaces and symbols only.');
    }
    if (this.current.state === 'making' || this.settingPassphrase) {
      throw busy();
    }
    this.settingPassphrase = true;
    try {
      if (!(await this.options.setPassphrase(passphrase, current))) {
        throw new BackupError(403, 'wrong_passphrase', 'That isn’t the current passphrase.');
      }
      // A backup still waiting opens with the earlier passphrase only, which would confuse.
      this.current = { state: 'none' };
      this.ticket = undefined;
      await this.options.clear();
      this.options.log?.('passphrase set');
    } finally {
      this.settingPassphrase = false;
    }
    return this.describe();
  }

  /**
   * A secret for one download address. Browsers can't send a sign-in with a plain download, and
   * reading a large backup into the page's memory first could crash a phone.
   */
  async createTicket(token: string): Promise<string> {
    await this.authorize(token);
    await this.dropOld();
    if (this.current.state !== 'ready') {
      throw new BackupError(404, 'no_backup', 'That backup is gone. Please make a new one.');
    }
    const ticket = randomBytes(32).toString('base64url');
    this.ticket = { hash: sha256(ticket), expiresAt: this.now() + TICKET_MS };
    return ticket;
  }

  /** The file a ticket is for. */
  async redeem(ticket: string): Promise<{ file: string; size: number }> {
    await this.dropOld();
    const valid =
      this.ticket &&
      this.ticket.expiresAt > this.now() &&
      timingSafeEqual(this.ticket.hash, sha256(ticket));
    if (!valid || this.current.state !== 'ready') {
      throw new BackupError(
        404,
        'no_backup',
        'This download has ended. Go back to Settings in Boshi and choose Download again.',
      );
    }
    return { file: this.current.file, size: this.current.size };
  }

  /** Deletes the backup once its hour is over. Called now and then, and before it is used. */
  async dropOld(): Promise<void> {
    if (this.current.state === 'ready' && Date.parse(this.current.until) <= this.now()) {
      this.current = { state: 'none' };
      this.ticket = undefined;
      await this.options.clear();
    }
  }

  private async authorize(token: string): Promise<void> {
    if (!token) {
      throw new BackupError(401, 'unauthorized', 'Please sign in again.');
    }
    if (!(await this.options.runsServer(token))) {
      throw new BackupError(
        403,
        'forbidden',
        'Only the person who runs this Boshi server can back it up.',
      );
    }
  }

  private async describe(): Promise<BackupStatus> {
    await this.dropOld();
    const passphraseSetAt = await this.options.passphraseSetAt();
    return { ...this.current, ...(passphraseSetAt ? { passphraseSetAt } : {}) };
  }

  private async make(): Promise<void> {
    const { log = () => undefined, clear, make } = this.options;
    const started = this.now();
    try {
      await clear();
      const name = nameFor(started);
      const size = await make(name);
      this.current = {
        state: 'ready',
        file: `${name}.tar`,
        size,
        until: new Date(this.now() + KEEP_MS).toISOString(),
      };
      log(`made one of ${String(size)} bytes in ${String(this.now() - started)}ms`);
    } catch (err) {
      this.current = { state: 'failed' };
      log(`failed: ${err instanceof Error ? err.message : 'unknown reason'}`);
      await clear().catch(() => undefined);
    }
  }
}
