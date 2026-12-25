// Correct, but a class per bucket, a prototype-free record, and a test on the shortfall.
// Refill uses the same arithmetic order: the oracle compares exact numbers.
class Bucket {
  private left: number;
  constructor(private readonly size: number, private readonly rate: number, private seen: number) {
    this.left = size;
  }
  spend(n: number, t: number) {
    const gained = ((t - this.seen) * this.rate) / 1000;
    this.seen = t;
    this.left = this.left + gained > this.size ? this.size : this.left + gained;
    if (n > this.size) return { ok: false, retryAfterMs: Number.POSITIVE_INFINITY };
    const missing = n - this.left;
    if (missing > 0) return { ok: false, retryAfterMs: Math.ceil((missing * 1000) / this.rate) };
    this.left = this.left - n;
    return { ok: true, retryAfterMs: 0 };
  }
}
export const createLimiter = (o: { capacity: number; refillPerSec: number; now: () => number }) => {
  const all: Record<string, Bucket> = Object.create(null);
  return {
    take: (key: string, n = 1) => {
      const t = o.now();
      return (all[key] ??= new Bucket(o.capacity, o.refillPerSec, t)).spend(n, t);
    },
  };
};
