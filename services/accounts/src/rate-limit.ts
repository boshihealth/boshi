/** A simple fixed-window counter per key, kept in memory (one small service, one process). */
export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(options: { limit: number; windowMs: number; now?: () => number }) {
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.now = options.now ?? Date.now;
  }

  /** Counts one request for the key; false once the key has used up this window. */
  take(key: string): boolean {
    const now = this.now();
    let entry = this.windows.get(key);
    if (!entry || now - entry.start >= this.windowMs) {
      entry = { start: now, count: 0 };
      this.windows.set(key, entry);
      this.prune(now);
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  private prune(now: number): void {
    if (this.windows.size < 1000) {
      return;
    }
    for (const [key, entry] of this.windows) {
      if (now - entry.start >= this.windowMs) {
        this.windows.delete(key);
      }
    }
  }
}
