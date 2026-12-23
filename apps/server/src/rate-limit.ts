import type { Context } from "hono";

export interface RateLimitStatus {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

export interface SlidingWindowRateLimiterOptions {
  readonly maxAttempts: number;
  readonly windowMs: number;
  readonly now?: (() => number) | undefined;
  readonly maxKeys?: number | undefined;
}

const DEFAULT_MAX_TRACKED_KEYS = 10_000;

export interface SlidingWindowRateLimiter {
  check(key: string): RateLimitStatus;
  record(key: string): void;
  clear(key: string): void;
}

/**
 * In-memory sliding-window rate limiter with deterministic clock injection for tests
 * and bounded key capacity to prevent memory exhaustion under spoofed IP/username floods.
 */
export function createSlidingWindowRateLimiter(
  options: SlidingWindowRateLimiterOptions,
): SlidingWindowRateLimiter {
  const { maxAttempts, windowMs } = options;
  const now = options.now ?? Date.now;
  const maxKeys = Math.max(1, options.maxKeys ?? DEFAULT_MAX_TRACKED_KEYS);
  const timestampsByKey = new Map<string, number[]>();

  function prune(key: string, currentMs: number): number[] {
    const existing = timestampsByKey.get(key);
    if (!existing || existing.length === 0) {
      return [];
    }
    const cutoff = currentMs - windowMs;
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      timestampsByKey.delete(key);
    } else if (recent.length !== existing.length) {
      timestampsByKey.set(key, recent);
    }
    return recent;
  }

  function evictIfNeeded(currentMs: number): void {
    if (timestampsByKey.size < maxKeys) {
      return;
    }
    const cutoff = currentMs - windowMs;
    for (const [trackedKey, timestamps] of timestampsByKey.entries()) {
      const recent = timestamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        timestampsByKey.delete(trackedKey);
      } else if (recent.length !== timestamps.length) {
        timestampsByKey.set(trackedKey, recent);
      }
    }
    while (timestampsByKey.size >= maxKeys) {
      const oldestKey = timestampsByKey.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      timestampsByKey.delete(oldestKey);
    }
  }

  return {
    check(key: string): RateLimitStatus {
      const currentMs = now();
      const recent = prune(key, currentMs);
      if (recent.length < maxAttempts) {
        return { allowed: true, retryAfterSeconds: 0 };
      }
      const oldestInWindow = recent[0] ?? currentMs;
      const remainingMs = Math.max(1000, oldestInWindow + windowMs - currentMs);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(remainingMs / 1000),
      };
    },

    record(key: string): void {
      const currentMs = now();
      const recent = prune(key, currentMs);
      if (!timestampsByKey.has(key)) {
        evictIfNeeded(currentMs);
      }
      recent.push(currentMs);
      timestampsByKey.set(key, recent);
    },

    clear(key: string): void {
      timestampsByKey.delete(key);
    },
  };
}

/**
 * Derives a stable rate-limit bucket key for the calling client.
 */
export function resolveClientRateLimitKey(c: Context): string {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded && forwarded.length > 0 && forwarded.length <= 128) {
    return forwarded.toLowerCase();
  }
  const realIp = c.req.header("x-real-ip")?.trim();
  if (realIp && realIp.length > 0 && realIp.length <= 128) {
    return realIp.toLowerCase();
  }
  return "local";
}
