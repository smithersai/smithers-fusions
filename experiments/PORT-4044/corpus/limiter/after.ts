export type Options = { capacity: number; refillPerSec: number; now: () => number };
export function createLimiter(o: Options) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    take(key: string, n = 1) {
      const t = o.now();
      let b = buckets.get(key);
      if (!b) {
        b = { tokens: o.capacity, at: t };
        buckets.set(key, b);
      }
      b.tokens = Math.min(o.capacity, b.tokens + ((t - b.at) * o.refillPerSec) / 1000);
      b.at = t;
      if (n > o.capacity) return { ok: false, retryAfterMs: Infinity };
      if (b.tokens >= n) {
        b.tokens -= n;
        return { ok: true, retryAfterMs: 0 };
      }
      return { ok: false, retryAfterMs: Math.ceil(((n - b.tokens) * 1000) / o.refillPerSec) };
    },
  };
}
