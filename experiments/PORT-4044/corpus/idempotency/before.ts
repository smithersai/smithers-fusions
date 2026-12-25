export function createIdempotency(o: { ttlMs: number; now: () => number }) {
  const done = new Map<string, unknown>();
  return {
    async run<T>(key: string, fingerprint: string, fn: () => Promise<T>): Promise<T> {
      if (done.has(key)) return done.get(key) as T;
      const value = await fn();
      done.set(key, value);
      return value;
    },
  };
}
