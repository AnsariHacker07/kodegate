/**
 * In-memory sliding-window limiter.
 * Keyed buckets hold timestamps of accepted hits, so limits are exact per window.
 * Used for API keys, phones, IPs and login attempts; a restart clears the counters,
 * which is acceptable because persistent caps (daily per phone) live in the database.
 */
export function createLimiter({ now = () => Date.now() } = {}) {
  const buckets = new Map();

  function sweep(ts) {
    if (buckets.size < 5000) return;
    for (const [key, hits] of buckets) {
      if (hits.length === 0 || hits[hits.length - 1] < ts - 24 * 3600 * 1000) buckets.delete(key);
    }
  }

  /**
   * Records a hit when under the limit.
   * @returns {{allowed: boolean, remaining: number, retryAfterSeconds: number}}
   */
  function hit(key, limit, windowMs) {
    const ts = now();
    sweep(ts);
    const hits = (buckets.get(key) || []).filter((t) => t > ts - windowMs);
    if (hits.length >= limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((hits[0] + windowMs - ts) / 1000));
      buckets.set(key, hits);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    hits.push(ts);
    buckets.set(key, hits);
    return { allowed: true, remaining: limit - hits.length, retryAfterSeconds: 0 };
  }

  function peek(key, limit, windowMs) {
    const ts = now();
    const hits = (buckets.get(key) || []).filter((t) => t > ts - windowMs);
    return { allowed: hits.length < limit, remaining: Math.max(0, limit - hits.length) };
  }

  function reset(key) {
    buckets.delete(key);
  }

  return { hit, peek, reset, size: () => buckets.size };
}

/** Exponential lockout for repeated failures (login, OTP guessing). */
export function createLockout({ baseMs = 60_000, maxMs = 30 * 60_000, now = () => Date.now() } = {}) {
  const state = new Map();

  function check(key) {
    const rec = state.get(key);
    if (!rec || !rec.until) return { locked: false };
    const ts = now();
    if (ts >= rec.until) {
      rec.until = 0;
      return { locked: false };
    }
    return { locked: true, retryAfterSeconds: Math.ceil((rec.until - ts) / 1000) };
  }

  function fail(key) {
    const rec = state.get(key) || { count: 0, until: 0 };
    rec.count += 1;
    if (rec.count >= 3) {
      const delay = Math.min(maxMs, baseMs * 2 ** (rec.count - 3));
      rec.until = now() + delay;
    }
    state.set(key, rec);
    return rec;
  }

  function clear(key) {
    state.delete(key);
  }

  return { check, fail, clear };
}
