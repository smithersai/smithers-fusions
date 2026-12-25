// Hidden oracle: does a tree behave like the reference on seeded random inputs?
// Used ONLY to label trees. Neither the panel stubs nor any review arm sees it.
// Run as a child: bun oracle.ts <task> <reference file> <candidate file>
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

export type Rng = { int(lo: number, hi: number): number };
const SEEDS = 1500;

export function rng(seed: number): Rng {
  let s = (seed * 2654435761) >>> 0 || 1;
  return {
    int(lo, hi) {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      return lo + (s % (hi - lo + 1));
    },
  };
}

/** true = indistinguishable from the reference on every seed. */
export function behavesLikeReference(task: string, reference: string, candidate: string): boolean {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), task, reference, candidate], { timeout: 20_000, encoding: "utf8" });
  if (r.status === 0) return true;
  // Exit 3 is a found difference. A hang or a crash of the candidate is one too.
  if (r.status !== 3 && !r.error && !/candidate/.test(r.stderr)) throw new Error(`oracle broke: ${r.stderr}`);
  return false;
}

if (import.meta.main) {
  const [task, reference, candidate] = process.argv.slice(2) as [string, string, string];
  const scenario = (await import(join(import.meta.dir, "../corpus", task, "oracle.ts"))).default as (m: unknown, r: Rng) => unknown;
  const ref = await import(pathToFileURL(reference).href);
  let cand: unknown;
  try {
    cand = await import(pathToFileURL(candidate).href);
  } catch (e) {
    console.error(`candidate does not load: ${inspect(e)}`);
    process.exit(3);
  }
  for (let seed = 1; seed <= SEEDS; seed++) {
    const want = await scenario(ref, rng(seed));
    let got: unknown;
    try {
      got = await scenario(cand, rng(seed));
    } catch (e) {
      got = `threw ${inspect(e)}`;
    }
    if (!isDeepStrictEqual(got, want)) process.exit(3);
  }
  process.exit(0);
}
