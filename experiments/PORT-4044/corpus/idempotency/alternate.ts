// Correct, but keys on expiry time and releases failures from a side handler.
type Slot = { expires: number; print: string; settled: Promise<any> };
export const createIdempotency = ({ ttlMs, now }: { ttlMs: number; now: () => number }) => {
  const slots: Record<string, Slot | undefined> = Object.create(null);
  return {
    async run(key: string, print: string, fn: () => Promise<any>): Promise<any> {
      const t = now();
      const old = slots[key];
      if (old === undefined || old.expires <= t) {
        const slot: Slot = { expires: t + ttlMs, print, settled: fn() };
        slots[key] = slot;
        slot.settled.catch(() => {
          if (slots[key] === slot) slots[key] = undefined;
        });
        return await slot.settled;
      }
      if (old.print === print) return old.settled;
      const conflict = new Error("conflict") as Error & { code: string };
      conflict.code = "IDEMPOTENCY_CONFLICT";
      throw conflict;
    },
  };
};
