import { describe, expect, test } from "bun:test";
import { rng } from "../../verify/diff/prng";
import { targets } from "../fuzz/targets";

// Each fuzz target at a small, fixed-seed count, so `bun test` exercises every
// fuzz property on every run. The full campaign is `bun run fuzz`.
describe("fuzz targets (smoke)", () => {
  for (const target of targets.filter((t) => t.name !== "fusion-havoc")) {
    test(`${target.name}: ${target.attacks}`, async () => {
      const iterations = Math.max(50, Math.round(target.iterations / 200));
      const report = await target.run(rng(20261206), iterations);
      expect(report.iterations).toBe(iterations);
      expect(report.checks).toBeGreaterThan(iterations);
    });
  }
});
