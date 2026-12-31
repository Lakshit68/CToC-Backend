export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  timestamps: number[];
}

/**
 * Sliding-window log rate limiter suitable for single-instance APIs.
 * Stores request timestamps per key in memory and evicts expired entries.
 *
 * Trade-off: state is local to one process; multi-instance deployments should
 * swap this store for Redis (e.g. Lua sliding window / INCR + EXPIRE).
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private lastCleanupMs = 0;

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  public consume(key: string): RateLimitResult {
    const now = this.nowFn();
    const windowStart = now - this.windowMs;

    this.maybeCleanup(now, windowStart);

    const existing = this.buckets.get(key);
    const activeTimestamps = existing ? existing.timestamps.filter((ts) => ts > windowStart) : [];

    if (activeTimestamps.length >= this.maxRequests) {
      const oldest = activeTimestamps[0] ?? now;
      const resetAtMs = oldest + this.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
      this.buckets.set(key, { timestamps: activeTimestamps });

      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds,
      };
    }

    activeTimestamps.push(now);
    this.buckets.set(key, { timestamps: activeTimestamps });

    const oldest = activeTimestamps[0] ?? now;
    const resetAtMs = oldest + this.windowMs;

    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - activeTimestamps.length),
      resetAtMs,
      retryAfterSeconds: 0,
    };
  }

  public reset(): void {
    this.buckets.clear();
  }

  public get trackedKeyCount(): number {
    return this.buckets.size;
  }

  private maybeCleanup(now: number, windowStart: number): void {
    if (now - this.lastCleanupMs < this.windowMs) return;
    this.lastCleanupMs = now;

    for (const [key, entry] of this.buckets.entries()) {
      const fresh = entry.timestamps.filter((ts) => ts > windowStart);
      if (fresh.length === 0) {
        this.buckets.delete(key);
      } else {
        entry.timestamps = fresh;
      }
    }
  }
}
