/**
 * Shared shape of a fuzz target. A target is a deterministic function of a
 * seeded PRNG and an iteration count; it throws on the first violated property
 * and otherwise reports how many inputs it executed and how many properties it
 * checked. `test/fuzz/run.ts` runs the campaign; `test/unit/fuzz-smoke.test.ts`
 * runs every target at a small count inside `bun test`.
 */
import type { Rng } from "../../verify/diff/prng";

export type FuzzReport = { iterations: number; checks: number };

export type FuzzTarget = {
  name: string;
  /** What production boundary the target attacks. */
  attacks: string;
  /** Iterations for a full campaign at scale 1. */
  iterations: number;
  run(r: Rng, iterations: number): Promise<FuzzReport> | FuzzReport;
};

export class FuzzFailure extends Error {
  override readonly name = "FuzzFailure";
}

/** Fail with the offending input attached. */
export function check(condition: unknown, message: string, input?: unknown): asserts condition {
  if (!condition) {
    let rendered = "";
    if (input !== undefined) {
      try {
        rendered = `\n  input: ${JSON.stringify(input, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))?.slice(0, 2000)}`;
      } catch {
        rendered = `\n  input: ${String(input).slice(0, 2000)}`;
      }
    }
    throw new FuzzFailure(`${message}${rendered}`);
  }
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return Bun.deepEquals(a, b, true);
}
