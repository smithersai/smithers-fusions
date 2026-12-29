import { describe, expect, test } from "bun:test";
import { rng } from "../../verify/diff/prng";
import { targets } from "../fuzz/targets";

// Run a small fixed-seed sample of each target except fusion-havoc.
// Use `bun run fuzz` for the full campaign.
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
