import type { Rng } from "../../bench/oracle";
export default async (m: any, r: Rng): Promise<unknown> => {
  let now = r.int(0, 100);
  let runs = 0;
  const s = m.createIdempotency({ ttlMs: 50, now: () => now });
  const pending: Promise<unknown>[] = [];
  for (let i = 0; i < 25; i++) {
    now += r.int(0, 3) === 0 ? r.int(0, 60) : r.int(0, 10);
    const fails = r.int(0, 4) === 0;
    const ticks = r.int(0, 4);
    const p = Promise.resolve(
      s.run(`k${r.int(0, 2)}`, `f${r.int(0, 1)}`, async () => {
        const id = ++runs;
        for (let k = 0; k < ticks; k++) await null;
        if (fails) throw Object.assign(new Error("fn"), { code: `FN${id}` });
        return id;
      }),
    ).then((v) => v, (e: any) => `!${e.code ?? e.name}`);
    pending.push(p);
    if (r.int(0, 1) === 0) await p;
  }
  return [await Promise.all(pending), runs];
};
