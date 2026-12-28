import { isUsageDataOn } from '@boshi/fhir-model';
import { addCounts, parseCounts, type DailySummary, type UsageCounts } from '@boshi/usage';
import type { Project } from '@medplum/fhirtypes';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MedplumApi } from './medplum.ts';

/** Boshi's relay (services/usage-relay), which checks each summary and passes it on. */
const RELAY_URL = 'https://usage.boshihealth.com/v1/daily';
const FILE = 'usage.json';
const DAY_MS = 24 * 60 * 60_000;
/** Summaries go out over the six hours after a day ends, so households don't all send at once. */
const SEND_WITHIN_MS = 6 * 60 * 60_000;
/** A summary that couldn't be sent in this many days is dropped. */
const KEEP_DAYS = 7;

interface HouseholdUsage {
  /** The random ID sent with each summary. Only this file links it to the household. */
  id: string;
  /** Counts not sent yet, by day (UTC). */
  days: Record<string, UsageCounts>;
  lastSent?: SentSummary;
}

export interface SentSummary {
  /** ISO date-time. */
  at: string;
  summary: DailySummary;
}

/** For the household's admins, in Settings. */
export interface UsageStatus {
  /** False when whoever runs the server turned usage data off for every household. */
  serverAllows: boolean;
  lastSent?: SentSummary;
}

export interface UsageOptions {
  api: MedplumApi;
  /** Where counts wait to be sent. */
  dataDir: string;
  /** False for BOSHI_USAGE_DATA=off: nothing is counted, kept or sent. */
  serverAllows: boolean;
  boshiVersion: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * Anonymous usage data (ADR-021). Browsers hand their counts to this service on the household's own
 * server; once a day it sends each household's summary. The household's choice is read from its
 * Project each time, and as soon as it is off, everything kept here is deleted, the ID included.
 */
export class Usage {
  private readonly options: UsageOptions;
  private readonly now: () => number;
  private households: Record<string, HouseholdUsage> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: UsageOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** Adds counts to today's, if the household allows it. */
  count(householdId: string, counts: UsageCounts): Promise<void> {
    return this.inTurn(async () => {
      if (!(await this.allowed(householdId))) {
        await this.forget(householdId);
        return;
      }
      const households = await this.load();
      const usage = (households[householdId] ??= { id: randomUUID(), days: {} });
      const today = dayOf(this.now());
      usage.days[today] = addCounts(usage.days[today] ?? { features: {}, errors: [] }, counts);
      await this.save();
    });
  }

  status(householdId: string): Promise<UsageStatus> {
    return this.inTurn(async () => {
      if (!(await this.allowed(householdId))) {
        await this.forget(householdId);
        return { serverAllows: this.options.serverAllows };
      }
      const lastSent = (await this.load())[householdId]?.lastSent;
      return { serverAllows: true, ...(lastSent ? { lastSent } : {}) };
    });
  }

  /** Sends every finished day that is due. A failed one is tried again next time. */
  sendDue(): Promise<void> {
    return this.inTurn(async () => {
      for (const householdId of Object.keys(await this.load())) {
        try {
          await this.sendHousehold(householdId);
        } catch {
          // The household's choice couldn't be read, so nothing is sent for it now.
          this.options.log?.('usage data: a household could not be checked; trying again later');
        }
      }
    });
  }

  private async sendHousehold(householdId: string): Promise<void> {
    if (!(await this.allowed(householdId))) {
      await this.forget(householdId);
      return;
    }
    const usage = (await this.load())[householdId];
    if (!usage) {
      return;
    }
    const now = this.now();
    const due = Object.keys(usage.days)
      .filter((day) => endOf(day) + delayOf(usage.id) <= now)
      .sort();
    if (due.length === 0) {
      return;
    }
    const medplumVersion = await this.options.api.version();
    for (const day of due) {
      const counts = usage.days[day];
      if (!counts) {
        continue;
      }
      const summary: DailySummary = {
        format: 1,
        household: usage.id,
        day,
        boshiVersion: this.options.boshiVersion,
        medplumVersion,
        ...counts,
      };
      const sent = await this.send(summary);
      if (sent) {
        usage.lastSent = { at: new Date(this.now()).toISOString(), summary };
      }
      if (sent || now - endOf(day) > KEEP_DAYS * DAY_MS) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete usage.days[day];
        await this.save();
      }
      if (!sent) {
        return;
      }
    }
  }

  private async send(summary: DailySummary): Promise<boolean> {
    let result;
    try {
      const response = await (this.options.fetch ?? fetch)(RELAY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(summary),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) {
        this.options.log?.('usage data: sent a daily summary');
        return true;
      }
      result = `HTTP ${String(response.status)}`;
    } catch {
      result = 'no answer';
    }
    this.options.log?.(`usage data: not sent (${result}); trying again later`);
    return false;
  }

  private async allowed(householdId: string): Promise<boolean> {
    if (!this.options.serverAllows) {
      return false;
    }
    const project = await this.options.api.read<Project>('Project', householdId);
    return project !== undefined && isUsageDataOn(project);
  }

  /** The household is being deleted. */
  clear(householdId: string): Promise<void> {
    return this.inTurn(() => this.forget(householdId));
  }

  private async forget(householdId: string): Promise<void> {
    const households = await this.load();
    if (households[householdId]) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete households[householdId];
      await this.save();
    }
  }

  private async load(): Promise<Record<string, HouseholdUsage>> {
    this.households ??= await readHouseholds(join(this.options.dataDir, FILE));
    return this.households;
  }

  private async save(): Promise<void> {
    await mkdir(this.options.dataDir, { recursive: true, mode: 0o700 });
    // Write beside the file, then swap: a crash part-way never leaves a half-written file.
    const file = join(this.options.dataDir, FILE);
    await writeFile(`${file}.tmp`, JSON.stringify(this.households), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }

  /** One thing at a time, so counts and sending never overwrite each other. */
  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** The saved counts. A file that can't be read is started again: losing a few counts is fine. */
async function readHouseholds(file: string): Promise<Record<string, HouseholdUsage>> {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, HouseholdUsage>;
    for (const usage of Object.values(saved)) {
      for (const [day, counts] of Object.entries(usage.days)) {
        // Counted by another version of Boshi: only what is on today's list may be sent.
        usage.days[day] = parseCounts(counts) ?? { features: {}, errors: [] };
      }
    }
    return saved;
  } catch {
    return {};
  }
}

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

const endOf = (day: string) => Date.parse(`${day}T00:00:00Z`) + DAY_MS;

/** How long after midnight UTC a household's summary goes out. Fixed, as its ID is. */
function delayOf(id: string): number {
  const share = createHash('sha256').update(id).digest().readUInt32BE(0) / 2 ** 32;
  return Math.floor(share * SEND_WITHIN_MS);
}
