// Wall time of the review step on identical input, arms interleaved.
//   bun experiments/PORT-4044/bench/latency.ts <out.json>
// Model time is SYNTHETIC: each stub call sleeps a fixed delay.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SmithersFusionsEngine } from "../../../src/engine";
import type { AgentFor } from "../../../src/pipeline";
import { diffAgentFor, evidenceAgentFor } from "../src/agents";
import { recheck, type Receipt } from "../src/evidence";
import { loadPanel, readCorpus, stubAgents, workDir, writeTree, type Call } from "./stubs";

const ROUNDS = 9;
const root = workDir("latency");
const panel = await loadPanel("limiter");
const text = readCorpus("limiter", "task.txt").trim();
let n = 0;

function pair(label: string, extraFiles: number) {
  const baseDir = writeTree(join(root, label, "base"), "limiter", readCorpus("limiter", "before.ts"));
  const treeDir = writeTree(join(root, label, "tree"), "limiter", readCorpus("limiter", "after.ts"));
  for (const dir of [baseDir, treeDir]) {
    for (let i = 0; i < extraFiles; i++) {
      if (i % 100 === 0) mkdirSync(join(dir, `lib/d${i / 100}`), { recursive: true });
      writeFileSync(join(dir, `lib/d${Math.floor(i / 100)}/f${i}.ts`), `export const v${i} = ${i};\n`.repeat(150));
    }
  }
  return { baseDir, treeDir };
}

async function timeReview(agentFor: AgentFor, calls: Call[]) {
  const engine = new SmithersFusionsEngine({ dir: join(root, `run-${n++}`), agentFor });
  const run = await engine.start(text, { panel: ["p0", "p1", "p2"], judge: "judge" });
  await engine.advance(run.runId);
  calls.length = 0;
  const t = performance.now();
  const state = await engine.advance(run.runId);
  const ms = performance.now() - t;
  if (state.lgtm !== true) throw new Error(`expected LGTM: ${JSON.stringify(state)}`);
  return { ms, calls: calls.length, summary: (state.output as { summary: string }).summary };
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { median: Math.round(s[s.length >> 1]!), min: Math.round(s[0]!), max: Math.round(s.at(-1)!) };
};

const results: Record<string, unknown> = { rounds: ROUNDS };
for (const [label, files, delayMs, rounds] of [
  ["small tree, 0 ms per call", 0, 0, ROUNDS],
  ["small tree, 1000 ms per call", 0, 1000, ROUNDS],
  ["5000-file tree, 0 ms per call", 5000, 0, 5],
] as const) {
  const dirs = pair(label.replaceAll(/\W+/g, "-"), files);
  const samples: Record<"A" | "B" | "C" | "recheckEdited" | "recheckSame", number[]> = { A: [], B: [], C: [], recheckEdited: [], recheckSame: [] };
  const modelCalls: Record<string, number> = {};
  for (let r = 0; r <= rounds; r++) {
    const calls: Call[] = [];
    const stubs = stubAgents(calls, { panel, delayMs });
    const scratchDir = join(root, `scratch-${n}`);
    const a = await timeReview(stubs, calls);
    const b = await timeReview(diffAgentFor(stubs, dirs), calls);
    const c = await timeReview(evidenceAgentFor(stubs, { ...dirs, scratchDir }), calls);
    const receipt = JSON.parse(readFileSync(c.summary.split("Receipt: ")[1]!, "utf8")) as Receipt;
    let t = performance.now();
    if (!(await recheck(receipt, dirs.treeDir, scratchDir)).sameTree) throw new Error("expected the same tree");
    const same = performance.now() - t;
    const stale = { ...receipt, treeHash: "" }; // forces re-execution on the same bytes
    t = performance.now();
    if ((await recheck(stale, dirs.treeDir, scratchDir)).state !== "holds") throw new Error("expected the receipt to hold");
    const edited = performance.now() - t;
    if (r === 0) continue; // warm-up
    samples.A.push(a.ms);
    samples.B.push(b.ms);
    samples.C.push(c.ms);
    samples.recheckSame.push(same);
    samples.recheckEdited.push(edited);
    Object.assign(modelCalls, { A: a.calls, B: b.calls, C: c.calls });
  }
  const row = { rounds, modelCalls, ms: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v)])) };
  results[label] = row;
  console.error(`${label}: ${JSON.stringify(row)}`);
}
writeFileSync(process.argv[2]!, JSON.stringify(results, null, 1));
process.exit(0);
