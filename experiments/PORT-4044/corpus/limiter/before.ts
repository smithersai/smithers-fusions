export type Options = { capacity: number; refillPerSec: number; now: () => number };
export function createLimiter(o: Options) {
  const windows = new Map<string, { start: number; used: number }>();
  const length = (o.capacity / o.refillPerSec) * 1000;
  return {
    take(key: string, n = 1) {
      const t = o.now();
      let w = windows.get(key);
      if (!w || t - w.start >= length) {
        w = { start: t, used: 0 };
        windows.set(key, w);
      }
      if (w.used + n > o.capacity) return { ok: false };
      w.used += n;
      return { ok: true };
    },
  };
}
