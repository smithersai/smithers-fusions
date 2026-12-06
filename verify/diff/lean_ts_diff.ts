#!/usr/bin/env bun
/**
 * Lean <-> TypeScript differential fuzzer.
 *
 *   bun verify/diff/lean_ts_diff.ts [--iters N] [--seed S]
 *
 * Generates seeded random vectors for the four modeled functions, asks the
 * production TypeScript for its answer, pipes the same vectors through the
 * proved Lean model (`lake exe fusions-lean-ref`, built by `lake build`), and
 * fails on the first disagreement. Agreement is what connects the Lean
 * theorems to the code that ships.
 *
 * Exit 0: every vector agreed. Exit 1: a mismatch (printed with its vector).
 * Exit 2: the oracle binary is missing or crashed (fail closed, never skipped).
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { numberArg, rng } from "./prng";
import {
  defaultsVector,
  deriveVector,
  idsVector,
  makeDefaultsHomes,
  makeRouteHomes,
  normalizeRouteAnswer,
  routeVector,
  type Vector,
} from "./vectors";

const iters = numberArg("iters", "DIFF_ITERS", 20_000);
const seed = numberArg("seed", "DIFF_SEED", 0x5eed);
const oracle = resolve(
  process.env.FUSIONS_LEAN_REF ?? join(import.meta.dir, "..", "lean", ".lake", "build", "bin", "fusions-lean-ref"),
);

if (!existsSync(oracle)) {
  console.error(`lean_ts_diff: oracle binary not found at ${oracle}. Run \`lake build\` in verify/lean first.`);
  process.exit(2);
}

type Family = { name: string; count: number; make: () => Vector; normalize?: (answer: string) => string };

const r = rng(seed);
const routeHomes = makeRouteHomes();
const defaultsHomes = makeDefaultsHomes();
const families: Family[] = [
  { name: "deriveStateFromOutputs", count: iters, make: () => deriveVector(r) },
  { name: "resolveModelSpec+resolveAgent", count: Math.ceil(iters / 2), make: () => routeVector(r, routeHomes), normalize: normalizeRouteAnswer },
  { name: "assignPanelIds", count: Math.ceil(iters / 2), make: () => idsVector(r) },
  { name: "defaultPanel+defaultJudge", count: Math.ceil(iters / 10), make: () => defaultsVector(r, defaultsHomes) },
];

let failed = false;
let total = 0;
try {
  for (const family of families) {
    const vectors: Vector[] = [];
    for (let i = 0; i < family.count; i++) vectors.push(family.make());
    const proc = Bun.spawn([oracle], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    proc.stdin.write(vectors.map((v) => v.line).join("\n") + "\n");
    await proc.stdin.end();
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code !== 0) {
      console.error(`lean_ts_diff: oracle exited ${code} on family ${family.name}`);
      process.exit(2);
    }
    const answers = text.split("\n");
    if (answers.at(-1) === "") answers.pop();
    if (answers.length !== vectors.length) {
      console.error(`lean_ts_diff: ${family.name}: sent ${vectors.length} vectors, oracle answered ${answers.length}`);
      process.exit(2);
    }
    let mismatches = 0;
    const distinct = new Set<string>();
    for (let i = 0; i < vectors.length; i++) {
      const lean = family.normalize ? family.normalize(answers[i]!) : answers[i]!;
      distinct.add(lean);
      if (lean !== vectors[i]!.expected) {
        if (mismatches++ < 5) {
          console.error(`MISMATCH ${family.name}\n  vector: ${JSON.stringify(vectors[i]!.line)}\n  ts    : ${JSON.stringify(vectors[i]!.expected)}\n  lean  : ${JSON.stringify(lean)}`);
        }
      }
    }
    total += vectors.length;
    console.log(`${mismatches === 0 ? "ok  " : "FAIL"} ${family.name}: ${vectors.length} vectors, ${distinct.size} distinct answers, ${mismatches} mismatches`);
    if (mismatches > 0) failed = true;
  }
} finally {
  routeHomes.cleanup();
  defaultsHomes.cleanup();
}

console.log(`lean_ts_diff: ${total} vectors, seed ${seed}, ${failed ? "MISMATCH" : "0 mismatches"}`);
process.exit(failed ? 1 : 0);
