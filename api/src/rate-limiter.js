
"use strict";

/**
 * In-memory, per-key fixed-window rate limiter.
 *
 * @param {{
 *   limit?: number,
 *   windowMs?: number,
 *   now?: () => number,
 *   maxEntries?: number
 * }} options
 */
const createRateLimiter = ({
  limit = 5,
  windowMs = 60_000,
  now = Date.now,
  maxEntries = 10_000,
} = {}) => {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("Rate limit must be a positive integer.");
  }
  if (!Number.isFinite(windowMs) || windowMs < 1) {
    throw new Error("Rate-limit window must be positive.");
  }

  const entries = new Map();

  const prune = (currentTime) => {
    for (const [key, entry] of entries) {
      if (entry.resetAt <= currentTime) entries.delete(key);
    }

    while (entries.size >= maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  };

  return {
    /**
     * @param {string} key
     * @returns {{allowed: boolean, remaining: number, retryAfterMs: number}}
     */
    check(key) {
      if (typeof key !== "string" || key.length === 0) {
        throw new Error("Rate-limit key must be a non-empty string.");
      }

      const currentTime = now();
      let entry = entries.get(key);

      if (entry === undefined || entry.resetAt <= currentTime) {
        if (entries.size >= maxEntries) prune(currentTime);

        entry = {
          count: 0,
          resetAt: currentTime + windowMs,
        };
        entries.set(key, entry);
      }

      if (entry.count >= limit) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterMs: Math.max(0, entry.resetAt - currentTime),
        };
      }

      entry.count += 1;

      return {
        allowed: true,
        remaining: limit - entry.count,
        retryAfterMs: 0,
      };
    },

    /** @param {string} key */
    reset(key) {
      entries.delete(key);
    },

    clear() {
      entries.clear();
    },
  };
};

module.exports = { createRateLimiter };
