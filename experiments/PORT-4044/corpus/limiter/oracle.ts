import type { Rng } from "../../bench/oracle";
export default (m: any, r: Rng): unknown => {
  let now = r.int(0, 5000);
  const l = m.createLimiter({ capacity: r.int(1, 6), refillPerSec: r.int(1, 7), now: () => now });
  return Array.from({ length: 40 }, () => {
    now += r.int(0, 3) === 0 ? r.int(0, 4000) : r.int(0, 200);
    return l.take(`k${r.int(0, 2)}`, r.int(0, 4) === 0 ? r.int(1, 8) : undefined);
  });
};
