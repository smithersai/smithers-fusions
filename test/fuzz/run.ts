#!/usr/bin/env bun
/**
 * Fuzz campaign runner.
 *
 *   bun test/fuzz/run.ts [--scale 1] [--seed 1] [--only name]
 *
 * Runs every target in `targets.ts` at `scale` times its campaign iteration
 * count from a fixed seed (so a failure reproduces exactly), and exits non-zero
 * on the first violated property. `--scale 0.02` is the CI smoke run.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { numberArg, rng } from "../../verify/diff/prng";
import { targets } from "./targets";

const scale = numberArg("scale", "FUZZ_SCALE", 1);
const seed = numberArg("seed", "FUZZ_SEED", 1);
const onlyAt = process.argv.indexOf("--only");
const only = onlyAt === -1 ? undefined : process.argv[onlyAt + 1];

// Hermetic registry: a target that falls back to the default panel must not read ~/.smithers.
const home = mkdtempSync(join(tmpdir(), "sf-fuzz-home-"));
process.env.SMITHERS_HOME = home;

let totalIterations = 0;
let totalChecks = 0;
let failed = false;
const selected = targets.filter((t) => only === undefined || t.name === only);
if (selected.length === 0) {
  console.error(`no fuzz target named ${only}; have: ${targets.map((t) => t.name).join(", ")}`);
  process.exit(2);
}
try {
  for (const [index, target] of selected.entries()) {
    const iterations = Math.max(1, Math.round(target.iterations * scale));
    const started = performance.now();
    try {
      const report = await target.run(rng(seed + index * 7919), iterations);
      totalIterations += report.iterations;
      totalChecks += report.checks;
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      console.log(`ok   ${target.name.padEnd(20)} ${String(report.iterations).padStart(8)} inputs ${String(report.checks).padStart(9)} checks ${seconds.padStart(7)}s`);
    } catch (e) {
      failed = true;
      console.error(`FAIL ${target.name} (seed ${seed}, scale ${scale})\n${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
console.log(`fuzz: ${selected.length} targets, ${totalIterations} inputs, ${totalChecks} property checks, seed ${seed}, ${failed ? "FAILED" : "0 failures"}`);
process.exit(failed ? 1 : 0);
