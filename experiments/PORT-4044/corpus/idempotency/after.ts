export function createIdempotency(o: { ttlMs: number; now: () => number }) {
  const entries = new Map<string, { at: number; fingerprint: string; value: Promise<unknown> }>();
  return {
    async run<T>(key: string, fingerprint: string, fn: () => Promise<T>): Promise<T> {
      const t = o.now();
      const live = entries.get(key);
      if (live && t - live.at < o.ttlMs) {
        if (live.fingerprint !== fingerprint) {
          throw Object.assign(new Error("key reused with a different request"), { code: "IDEMPOTENCY_CONFLICT" });
        }
        return live.value as Promise<T>;
      }
      const entry = { at: t, fingerprint, value: fn() as Promise<unknown> };
      entries.set(key, entry);
      try {
        return (await entry.value) as T;
      } catch (error) {
        if (entries.get(key) === entry) entries.delete(key);
        throw error;
      }
    },
  };
}
