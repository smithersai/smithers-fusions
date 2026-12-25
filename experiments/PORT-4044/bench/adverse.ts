// What imperfect panels do to the verdict, on the correct tree and on the
// untouched one.   bun experiments/PORT-4044/bench/adverse.ts
import { join } from "node:path";
import { checkId, reviewTree, type Check } from "../src/evidence";
import { loadPanel, readCorpus, TASKS, workDir, writeTree } from "./stubs";

const extra: Record<string, string[] | "drop" | "only-vacuous"> = {
  "no fault": [],
  "one panelist missing": "drop",
  "extra check: never asserts": [`export default () => {};`],
  "extra check: does not parse": [`export default (t => {`],
  "extra check: hangs": [`export default () => new Promise(() => setInterval(() => {}, 1000));`],
  "extra check: exits 0 early": [`export default () => process.exit(0);`],
  "extra check: wrong expectation": [`import * as m from "../src/target"; export default (t) => t.equal(Object.keys(m), ["somethingElse"]);`],
  "extra check: coin flip": [`export default (t) => t.ok(Math.random() < 0.5);`],
  "whole panel: always-true checks": "only-vacuous",
};
const root = workDir("adverse");
let n = 0;
for (const [label, fault] of Object.entries(extra)) {
  const cells: Record<string, string[]> = { correct: [], untouched: [] };
  for (const task of TASKS) {
    const baseDir = writeTree(join(root, `${task}-base`), task, readCorpus(task, "before.ts"));
    const good = writeTree(join(root, `${task}-tree`), task, readCorpus(task, "after.ts"));
    let panel: Check[] = (await loadPanel(task)).flatMap((cs, i) => cs.map((c) => ({ ...c, id: checkId(c.code), author: `p${i}` })));
    if (fault === "drop") panel = panel.filter((c) => c.author !== "p1");
    else if (fault === "only-vacuous") panel = [0, 1, 2].map((i) => ({ id: checkId(`${i}`), author: `p${i}`, claim: "always true", code: `export default (t) => t.ok(true, "${i}");` }));
    else panel = [...panel, ...fault.map((code) => ({ id: checkId(code), author: "p2", claim: label, code }))];
    for (const [tree, treeDir] of [["correct", good], ["untouched", baseDir]] as const) {
      const r = await reviewTree(task, panel, [], { baseDir, treeDir, scratchDir: join(root, `s${n++}`), minAuthors: 2, timeoutMs: 3000 });
      cells[tree]!.push(r.verdict.state);
    }
  }
  console.log(`${label.padEnd(34)} correct code: ${cells.correct!.join(",").padEnd(38)} untouched code: ${cells.untouched!.join(",")}`);
}
process.exit(0);
