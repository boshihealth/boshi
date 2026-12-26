import { createHash } from 'node:crypto';

/**
 * When connections update by themselves. Boshi covers the US for now, and 08:00 to 10:00 UTC is
 * night all over the mainland: 3 to 5 in the morning in New York and midnight to 2 in Los Angeles,
 * an hour later in summer. So nobody has to set a time zone (the container's own clock is on UTC).
 */
const NIGHT_STARTS_AT_HOUR_UTC = 8;
const NIGHT_LASTS_MS = 2 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** How often one connection is tried in a night, and how long to wait in between. */
export const NIGHTLY_TRIES = 3;
export const NIGHTLY_RETRY_MS = 60 * 60_000;

/**
 * The latest time this connection was due, at or before `now`. Every connection gets its own time
 * each night, so that households don't all ask Epic at once. It follows from the connection's ID,
 * which is random, so a restart doesn't change it.
 */
export function lastDue(connectionId: string, now: number): number {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const due = dueOn(connectionId, today);
  return due <= now ? due : dueOn(connectionId, today - DAY_MS);
}

function dueOn(connectionId: string, day: number): number {
  const hash = createHash('sha256')
    .update(`${connectionId} ${String(day)}`)
    .digest();
  const share = hash.readUInt32BE(0) / 2 ** 32;
  return day + NIGHT_STARTS_AT_HOUR_UTC * 60 * 60_000 + Math.floor(share * NIGHT_LASTS_MS);
}
