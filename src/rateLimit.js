export function createRateLimiter() {
  /** @type {Map<string, { timestamps: number[], maxAttempts: number, windowMs: number }>} */
  const buckets = new Map();

  function prune(entry, now) {
    const cutoff = now - entry.windowMs;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    return entry.timestamps;
  }

  function check(key, now = Date.now()) {
    const entry = buckets.get(key);
    if (!entry) return { allowed: true, retryAfterSeconds: 0, remaining: null };
    const recent = prune(entry, now);
    if (recent.length === 0) {
      buckets.delete(key);
      return { allowed: true, retryAfterSeconds: 0, remaining: entry.maxAttempts };
    }
    if (recent.length >= entry.maxAttempts) {
      const oldest = recent[0];
      const retryMs = Math.max(0, oldest + entry.windowMs - now);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)),
        remaining: 0,
      };
    }
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, entry.maxAttempts - recent.length),
    };
  }

  function recordFailure(key, maxAttempts, windowMs, now = Date.now()) {
    let entry = buckets.get(key);
    if (!entry) {
      entry = { timestamps: [], maxAttempts, windowMs };
      buckets.set(key, entry);
    } else {
      entry.maxAttempts = maxAttempts;
      entry.windowMs = windowMs;
      prune(entry, now);
    }
    entry.timestamps.push(now);
    const remaining = Math.max(0, maxAttempts - entry.timestamps.length);
    const blocked = entry.timestamps.length >= maxAttempts;
    const retryAfterSeconds = blocked
      ? Math.max(1, Math.ceil((entry.timestamps[0] + windowMs - now) / 1000))
      : 0;
    return { blocked, remaining, retryAfterSeconds };
  }

  function reset(key) {
    buckets.delete(key);
  }

  function resetMatching(predicate) {
    for (const key of Array.from(buckets.keys())) {
      if (predicate(key)) {
        buckets.delete(key);
      }
    }
  }

  function isBlocked(key, now = Date.now()) {
    return !check(key, now).allowed;
  }

  return { check, recordFailure, reset, resetMatching, isBlocked };
}
