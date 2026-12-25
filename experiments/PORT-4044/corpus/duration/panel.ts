import type { StubPanel } from "../../bench/stubs";
const head = `import { parseDuration } from "../src/target";\n`;
export default [
  [
    { claim: "parts add up", code: `${head}export default (t) => { t.equal(parseDuration("1h30m"), 5400000); t.equal(parseDuration("2d12h"), 216000000); t.equal(parseDuration("1s500ms"), 1500); };` },
    { claim: "malformed text is still refused", code: `${head}export default async (t) => { for (const bad of ["", "5", "h", "1h ", "1x"]) await t.throws(() => parseDuration(bad), "accepted " + JSON.stringify(bad)); };` },
  ],
  [
    { claim: "fractions work", code: `${head}export default (t) => { t.equal(parseDuration("1.5h"), 5400000); t.equal(parseDuration("0.25s"), 250); };` },
    { claim: "units may not repeat or go up", code: `${head}export default async (t) => { t.equal(parseDuration("1h1m"), 3660000); for (const bad of ["1m1h", "1h1h", "1ms1s"]) await t.throws(() => parseDuration(bad), "accepted " + bad); };` },
  ],
  [
    { claim: "a leading minus negates everything", code: `${head}export default async (t) => { t.equal(parseDuration("-1m30s"), -90000); await t.throws(() => parseDuration("-")); await t.throws(() => parseDuration("1m-30s")); };` },
    { claim: "results are whole milliseconds", code: `${head}export default (t) => { t.equal(parseDuration("1.6ms"), 2); t.equal(parseDuration("1.2ms"), 1); };` },
  ],
] satisfies StubPanel;
