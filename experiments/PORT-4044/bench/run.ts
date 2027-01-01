// Accuracy on identical trees, through the unmodified SmithersFusionsEngine.
//   bun experiments/PORT-4044/bench/run.ts <task> <out.json>
// smithers logs to stdout, so results go to the file and to stderr.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SmithersFusionsEngine } from "../../../src/engine";
import type { AgentFor } from "../../../src/pipeline";
import { diffAgentFor, evidenceAgentFor } from "../src/agents";
import { decide, type Receipt } from "../src/evidence";
import { behavesLikeReference } from "./oracle";
import { mutantsOf } from "./mutants";
import { loadPanel, readCorpus, stubAgents, workDir, writeTree, type Call, type Task } from "./stubs";

const task = process.argv[2] as Task;
const outFile = process.argv[3]!;
const config = { panel: ["p0", "p1", "p2"], judge: "judge" };
const text = readCorpus(task, "task.txt").trim();
const before = readCorpus(task, "before.ts");
const after = readCorpus(task, "after.ts");
const panel = await loadPanel(task);
const root = workDir(task);
const baseDir = writeTree(join(root, "base"), task, before);
const refFile = join(writeTree(join(root, "ref"), task, after), "src/target.ts");

const trees = [
  { name: "correct", source: after },
  { name: "correct, comment added", source: `// token\n${after}` },
  { name: "guidance never applied", source: before },
  ...mutantsOf(after),
];

async function review(label: string, treeDir: string, agentFor: AgentFor, calls: Call[]) {
  const engine = new SmithersFusionsEngine({ dir: join(root, "runs", label), agentFor });
  // The unmodified harness agents run in process.cwd(), so give every arm that.
  process.chdir(treeDir);
  const run = await engine.start(text, config);
  await engine.advance(run.runId);
  calls.length = 0;
  const state = await engine.advance(run.runId);
  if (state.lgtm === null) throw new Error(`no verdict: ${JSON.stringify(state)}`);
  const promptHash = createHash("sha256").update(calls.map((c) => `${c.role} ${c.id} ${c.prompt}`).sort().join("\0")).digest("hex");
  return { lgtm: state.lgtm, promptHash, calls: calls.length, output: state.output };
}

const rows = [];
for (const [i, tree] of trees.entries()) {
  const treeDir = writeTree(join(root, `tree-${i}`), task, tree.source);
  const good = behavesLikeReference(task, refFile, join(treeDir, "src/target.ts"));
  const calls: Call[] = [];
  const stubs = stubAgents(calls, { panel });
  const a = await review(`a${i}`, treeDir, stubs, calls);
  const b = await review(`b${i}`, treeDir, diffAgentFor(stubs, { baseDir, treeDir }), calls);
  const suite = spawnSync(process.execPath, ["suite.ts"], { cwd: treeDir, timeout: 10_000 }).status === 0;
  const scratchDir = join(root, `scratch-${i}`);
  const c = await review(`c${i}`, treeDir, evidenceAgentFor(stubs, { baseDir, treeDir, scratchDir, timeoutMs: 3000 }), calls);
  const path = (c.output as { summary: string }).summary.split("Receipt: ")[1]!;
  const receipt = (await Bun.file(path).json()) as Receipt;
  // Fewer panelists: the same recorded outcomes, re-decided.
  const byPanel = [1, 2, 3].map((n) =>
    decide(receipt.outcomes.filter((o) => Number(o.check.author.slice(1)) < n), Math.min(2, n)).lgtm,
  );
  if (byPanel[2] !== c.lgtm) throw new Error("the re-derived verdict differs from the engine's");
  rows.push({
    name: tree.name, good,
    a: { lgtm: a.lgtm, promptHash: a.promptHash, calls: a.calls },
    b: { promptHash: b.promptHash, calls: b.calls, suite },
    c: { lgtm: c.lgtm, calls: c.calls, byPanel, classes: receipt.outcomes.map((o) => o.class) },
  });
}
writeFileSync(outFile, JSON.stringify({ task, rows }, null, 1));
console.error(`${task} (${Math.round(performance.now() / 1000)} s): ${rows.length} trees, ${rows.filter((r) => r.good).length} good`);
process.exit(0);
