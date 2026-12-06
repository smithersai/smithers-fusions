#!/usr/bin/env bun
/**
 * Benchmark suite with a zero-tolerance parity gate.
 *
 *   bun bench/run.ts [--rounds 30] [--seed 7] [--json out.json]
 *
 * Method
 *  1. PARITY GATE. Before any timing, every benchmarked function runs over a
 *     seeded corpus and its answer is compared with an independent reference
 *     (`bench/reference.ts`, or the known canonical value). One mismatch aborts
 *     the run with exit 1: a fast wrong answer is never reported.
 *  2. COLD. The first sample of each benchmark is taken before any warm-up and
 *     reported separately (it includes JIT tiering and lazy initialization).
 *  3. WARM, INTERLEAVED. After warm-up, `rounds` rounds are run; each round
 *     takes one sample of every benchmark in turn (A B C A B C ...), so slow
 *     drift of the machine lands on all benchmarks equally instead of on
 *     whichever ran last. A sample times a fixed batch and reports ns/op.
 *  4. STATISTICS. Per benchmark: min, median, p95, p99 and interquartile range
 *     of the warm samples.
 *
 * The `fuse` benchmark drives the real smithers runtime (Effect + bun:sqlite on
 * a temp database) with stub agents: it measures the orchestration overhead a
 * fusion adds on top of the model calls themselves.
 */
import { writeFileSync } from "node:fs";
import { assignPanelIds, resolveModelSpec } from "../src/agents";
import { coerceToSchema } from "../src/coerce";
import { deriveStateFromOutputs } from "../src/engine";
import { fuse } from "../src/fusion";
import { tableNameFor } from "../src/outputs";
import { MAX_REVIEW_ITERATIONS } from "../src/pipeline";
import { finalAnswer, judgment } from "../src/schemas";
import type { AgentLike, PanelMember } from "../src/types";
import { numberArg, rng } from "../verify/diff/prng";
import { cellsFromOutputs, makeRouteHomes, outputsFromCells, randomSpec } from "../verify/diff/vectors";
import { referenceAssignIds, referenceDerive, referenceParseSpec, referenceTableName } from "./reference";

const rounds = numberArg("rounds", "BENCH_ROUNDS", 30);
const seed = numberArg("seed", "BENCH_SEED", 7);
const jsonAt = process.argv.indexOf("--json");
const jsonPath = jsonAt === -1 ? undefined : process.argv[jsonAt + 1];

type Row = Record<string, unknown> & { nodeId?: string };
type Bench = {
  name: string;
  /** Operations per timed sample. */
  batch: number;
  /** Corpus comparisons made by the parity gate. */
  parity(): Promise<number> | number;
  /** Run `batch` operations; return a value derived from the results so nothing is optimized away. */
  sample(): Promise<number> | number;
};

let mismatches = 0;
function same(what: string, got: unknown, want: unknown, input: unknown): void {
  if (!Bun.deepEquals(got, want, true)) {
    mismatches++;
    if (mismatches <= 5) {
      console.error(`PARITY MISMATCH ${what}\n  input: ${JSON.stringify(input)?.slice(0, 600)}\n  got  : ${JSON.stringify(got)}\n  want : ${JSON.stringify(want)}`);
    }
  }
}

const r = rng(seed);

// --- corpora ---------------------------------------------------------------

const STATUSES = [undefined, "running", "finished", "failed", "cancelled", "continued", "waiting-approval", "waiting-event", "waiting-timer"];
const GATES = ["u", "a", "d"];
const deriveCorpus: { real: string | undefined; outs: Record<string, Row[]>; cells: string }[] = [];
for (let i = 0; i < 4000; i++) {
  const cells: string[] = [r.bool(0.9) ? "1" : "0", r.bool(0.85) ? "a" : r.pick(GATES), r.bool(0.9) ? "1" : "0", r.bool(0.85) ? "a" : r.pick(GATES)];
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
    cells.push(r.bool(0.9) ? "f" : r.pick(["n", "t", "f"]), r.bool(0.9) ? "a" : r.pick(GATES), r.bool(0.9) ? "1" : "0", r.bool(0.9) ? "a" : r.pick(GATES));
  }
  const outs = outputsFromCells(r, cells);
  deriveCorpus.push({ real: r.pick(STATUSES), outs, cells: cellsFromOutputs(outs) });
}
/** The deepest input: all 16 iterations spent, so the deriver walks every row. */
const exhaustedCells = ["1", "a", "1", "a", ...Array.from({ length: MAX_REVIEW_ITERATIONS }, () => ["f", "a", "1", "a"]).flat()];
const exhaustedOuts = outputsFromCells(rng(1), exhaustedCells);

const homes = makeRouteHomes();
const specCorpus = Array.from({ length: 4000 }, () => randomSpec(r, homes));
homes.cleanup();

const ID_POOL = ["a", "b", "a#2", "a#3", "a#2#2", "codex", "codex#2", ""];
const idCorpus = Array.from({ length: 2000 }, () => Array.from({ length: r.int(9) }, () => r.pick(ID_POOL)));
const collidingIds = ["a", "a", "a#2", "a", "a#2", "b", "a#3", "a"];

const WORDS = ["panel", "Response", "review", "Verdict", "final", "Answer", "URL", "HTTP", "Server", "id", "X", "v2"];
const keyCorpus = Array.from({ length: 2000 }, () => Array.from({ length: 1 + r.int(4) }, () => r.pick(WORDS)).join(""));

const canonicalAnswer = { answer: "Use a token bucket keyed by API key; reject with 429 and a Retry-After header.", caveats: ["Clock skew across replicas", "Burst size is a product decision"] };
const doubleEncoded = { answer: JSON.stringify(canonicalAnswer), caveats: [] };
const canonicalJudgment = {
  consensus: ["Token bucket", "429 with Retry-After"],
  contradictions: [{ topic: "storage", positions: ["Redis", "in-process"] }],
  uniqueInsights: [{ model: "codex", insight: "Key by API key, not IP" }],
  blindSpots: ["Multi-region"],
  recommendation: "Token bucket in Redis",
  confidence: "high" as const,
};
const stringFieldJudgment = Object.fromEntries(Object.entries(canonicalJudgment).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : v]));

const stub = (output: unknown): AgentLike => ({ supportsNativeStructuredOutput: true, async generate() { return { output }; } }) as AgentLike;
const member = (id: string, output: unknown): PanelMember => ({ id, spec: id, agent: stub(output) });
const fusePanel = ["a", "b", "c"].map((id) => member(id, { model: id, answer: `answer from ${id}`, confidence: "medium" }));
const fuseExpected = {
  answer: canonicalAnswer.answer,
  judgment: canonicalJudgment,
  panel: ["a", "b", "c"].map((id) => ({ model: id, answer: `answer from ${id}`, confidence: "medium" })),
  status: "finished",
};
let fuseRuns = 0;
async function fuseOnce(): Promise<number> {
  const result = await fuse({
    prompt: "How should we rate limit the public API?",
    panel: fusePanel,
    judge: member("judge", canonicalJudgment),
    synthesizer: member("synth", canonicalAnswer),
    runId: `bench-${process.pid}-${fuseRuns++}`,
    retries: 0,
  });
  // The parity gate for the end-to-end path runs on EVERY sample, cold and warm.
  same("fuse (smithers runtime)", result, fuseExpected, "stub panel a,b,c");
  return result.answer.length;
}

function projectState(st: ReturnType<typeof deriveStateFromOutputs>): unknown {
  return {
    status: st.status,
    phase: st.phase,
    pendingGate: st.pendingGate,
    needsResume: st.needsResume,
    iteration: st.iteration,
    lgtm: st.lgtm,
    src: st.output === undefined ? "none" : (st.output as { tag?: string }).tag,
  };
}

// --- benchmarks ------------------------------------------------------------

const benches: Bench[] = [
  {
    name: "deriveStateFromOutputs (16 iterations spent)",
    batch: 2000,
    parity() {
      for (const v of deriveCorpus) same("deriveStateFromOutputs", projectState(deriveStateFromOutputs("run", v.real, v.outs)), referenceDerive(v.real, v.cells, MAX_REVIEW_ITERATIONS), v.cells);
      same("deriveStateFromOutputs", projectState(deriveStateFromOutputs("run", "finished", exhaustedOuts)), referenceDerive("finished", cellsFromOutputs(exhaustedOuts), MAX_REVIEW_ITERATIONS), "exhausted");
      return deriveCorpus.length + 1;
    },
    sample() {
      let acc = 0;
      for (let i = 0; i < this.batch; i++) acc += deriveStateFromOutputs("run", "finished", exhaustedOuts).iteration;
      return acc;
    },
  },
  {
    name: "resolveModelSpec (mixed string specs)",
    batch: 4000,
    parity() {
      for (const spec of specCorpus) {
        const n = resolveModelSpec(spec);
        const got: Record<string, unknown> = { id: n.id };
        if (n.account !== undefined) got.account = n.account;
        if (n.provider !== undefined) got.provider = n.provider;
        if (n.model !== undefined) got.model = n.model;
        same("resolveModelSpec", got, referenceParseSpec(spec), spec);
      }
      return specCorpus.length;
    },
    sample() {
      let acc = 0;
      for (let i = 0; i < this.batch; i++) acc += resolveModelSpec(specCorpus[i % specCorpus.length]!).id.length;
      return acc;
    },
  },
  {
    name: "assignPanelIds (8 colliding ids)",
    batch: 4000,
    parity() {
      for (const ids of idCorpus) same("assignPanelIds", assignPanelIds(ids), referenceAssignIds(ids), ids);
      same("assignPanelIds", assignPanelIds(collidingIds), referenceAssignIds(collidingIds), collidingIds);
      return idCorpus.length + 1;
    },
    sample() {
      let acc = 0;
      for (let i = 0; i < this.batch; i++) acc += assignPanelIds(collidingIds).length;
      return acc;
    },
  },
  {
    name: "tableNameFor (camelCase keys)",
    batch: 4000,
    parity() {
      for (const key of keyCorpus) same("tableNameFor", tableNameFor(key), referenceTableName(key), key);
      return keyCorpus.length;
    },
    sample() {
      let acc = 0;
      for (let i = 0; i < this.batch; i++) acc += tableNameFor(keyCorpus[i % keyCorpus.length]!).length;
      return acc;
    },
  },
  {
    name: "coerceToSchema (already valid)",
    batch: 2000,
    parity() {
      same("coerceToSchema clean", coerceToSchema(finalAnswer, canonicalAnswer), canonicalAnswer, canonicalAnswer);
      return 1;
    },
    sample() {
      let acc = 0;
      for (let i = 0; i < this.batch; i++) acc += coerceToSchema(finalAnswer, canonicalAnswer).caveats.length;
      return acc;
    },
  },
  {
    name: "coerceToSchema (double-encoded answer)",
    batch: 2000,
    parity() {
      same("coerceToSchema double-encoded", coerceToSchema(finalAnswer, doubleEncoded), canonicalAnswer, doubleEncoded);
      same("coerceToSchema whole string", coerceToSchema(finalAnswer, JSON.stringify(canonicalAnswer)), canonicalAnswer, "string");
      return 2;
    },
    sample() {
      let acc = 0;
      for (let i = 0; i < this.batch; i++) acc += coerceToSchema(finalAnswer, doubleEncoded).caveats.length;
      return acc;
    },
  },
  {
    name: "coerceToSchema (judgment, JSON-string fields)",
    batch: 2000,
    parity() {
      same("coerceToSchema judgment", coerceToSchema(judgment, stringFieldJudgment), canonicalJudgment, stringFieldJudgment);
      return 1;
    },
    sample() {
      let acc = 0;
      for (let i = 0; i < this.batch; i++) acc += coerceToSchema(judgment, stringFieldJudgment).consensus.length;
      return acc;
    },
  },
  {
    name: "fuse (3 stub panelists, real smithers runtime)",
    batch: 1,
    parity: () => 0, // compared on every sample inside fuseOnce
    sample: fuseOnce,
  },
];

// --- run ---------------------------------------------------------------------

function quantile(sorted: number[], q: number): number {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (position - low);
}

async function timed(bench: Bench): Promise<number> {
  const start = Bun.nanoseconds();
  sink += await bench.sample();
  return (Bun.nanoseconds() - start) / bench.batch;
}

let sink = 0;
let comparisons = 0;
for (const bench of benches) comparisons += await bench.parity();
if (mismatches > 0) {
  console.error(`bench: PARITY GATE FAILED: ${mismatches} mismatches in ${comparisons} comparisons. No timings reported.`);
  process.exit(1);
}

const cold: number[] = [];
for (const bench of benches) cold.push(await timed(bench));
for (let i = 0; i < 5; i++) for (const bench of benches) await timed(bench);
const warm: number[][] = benches.map(() => []);
for (let round = 0; round < rounds; round++) {
  for (const [i, bench] of benches.entries()) warm[i]!.push(await timed(bench));
}
comparisons += fuseRuns;
if (mismatches > 0) {
  console.error(`bench: PARITY GATE FAILED during timing: ${mismatches} mismatches. No timings reported.`);
  process.exit(1);
}

const unit = (ns: number): string => (ns >= 1e6 ? `${(ns / 1e6).toFixed(2)} ms` : ns >= 1e3 ? `${(ns / 1e3).toFixed(2)} µs` : `${ns.toFixed(1)} ns`);
const results = benches.map((bench, i) => {
  const sorted = [...warm[i]!].sort((a, b) => a - b);
  return {
    name: bench.name,
    batch: bench.batch,
    samples: sorted.length,
    cold_ns: cold[i]!,
    min_ns: sorted[0]!,
    median_ns: quantile(sorted, 0.5),
    p95_ns: quantile(sorted, 0.95),
    p99_ns: quantile(sorted, 0.99),
    iqr_ns: quantile(sorted, 0.75) - quantile(sorted, 0.25),
  };
});

console.log(`bench: ${benches.length} benchmarks, ${rounds} interleaved warm rounds, seed ${seed}, bun ${Bun.version}`);
console.log(`${"benchmark".padEnd(48)} ${"cold".padStart(11)} ${"min".padStart(11)} ${"median".padStart(11)} ${"p95".padStart(11)} ${"p99".padStart(11)} ${"IQR".padStart(11)}`);
for (const row of results) {
  console.log(
    `${row.name.padEnd(48)} ${unit(row.cold_ns).padStart(11)} ${unit(row.min_ns).padStart(11)} ${unit(row.median_ns).padStart(11)} ${unit(row.p95_ns).padStart(11)} ${unit(row.p99_ns).padStart(11)} ${unit(row.iqr_ns).padStart(11)}`,
  );
}
console.log(`parity gate: ${comparisons} comparisons against independent references, ${mismatches} mismatches (tolerance 0)`);
if (jsonPath) writeFileSync(jsonPath, JSON.stringify({ rounds, seed, bun: Bun.version, comparisons, mismatches, sink, results }, null, 2) + "\n");
process.exit(0);
