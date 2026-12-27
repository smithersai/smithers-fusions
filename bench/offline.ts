// bun bench/offline.ts — pure recovery and prompt assembly, no workflow runs.
import { strict as assert } from "node:assert";
import { withCommittedDecision, type EngineState } from "../src/engine";
import { composeReviewContext, MAX_REVIEW_ITERATIONS } from "../src/pipeline";
import { judgePrompt } from "../src/prompts/judge";
import { synthesizePrompt } from "../src/prompts/synthesize";
import type { Judgment } from "../src/schemas";

const original = { summary: "Initial", changes: [{ file: "app.ts", description: "wire up" }] };
const fixes = Array.from({ length: MAX_REVIEW_ITERATIONS }, (_, i) => ({
  summary: "patch " + i,
  changes: Array.from({ length: 8 }, (_, j) => ({ file: "src/" + j, description: "change " + i + "." + j })),
}));
const pending: EngineState = {
  runId: "fixture", status: "waiting-approval", phase: "review", pendingGate: "review-0-gate",
  needsResume: false, iteration: 0, lgtm: false, output: { issues: ["missing field"] },
};
const responses = Array.from({ length: 8 }, (_, i) => ({
  model: "panel-" + i, answer: ("Evidence for option " + i + ". ").repeat(60),
}));
const judgment: Judgment = {
  consensus: ["fast"], contradictions: [{ topic: "cost", positions: ["high", "low"] }],
  uniqueInsights: responses.map(({ model }) => ({ model, insight: "from " + model })),
  blindSpots: ["availability"], recommendation: "measure", confidence: "medium",
};

// Independent expected text for the whole review history and panel evidence.
let history = "Initial\n- app.ts: wire up";
for (let i = 0; i < MAX_REVIEW_ITERATIONS; i++) {
  history += "\n\nFix " + (i + 1) + ":\npatch " + i;
  for (let j = 0; j < 8; j++) history += "\n- src/" + j + ": change " + i + "." + j;
}
let evidence = "Panel responses:";
for (const [i, response] of responses.entries()) {
  evidence += "\n" + (i + 1) + ". Model: " + response.model + "\nAnswer: " + response.answer;
}
const context = () => composeReviewContext(original, fixes);
const judge = () => judgePrompt("Choose", responses);
const synthesize = () => synthesizePrompt("Choose", judgment, responses, ["choice", "reason"]);
const recover = () => withCommittedDecision(pending, "approved");

assert.equal(context(), history);
assert.deepEqual(recover(), { ...pending, status: "running", pendingGate: null, needsResume: true });
for (const text of [judge(), synthesize()]) {
  assert.equal(text.slice(text.indexOf("Panel responses:"), text.indexOf("\n\nReturn")), evidence);
}
assert.deepEqual(JSON.parse(synthesize().split("Judgment:\n")[1].split("\n\nPanel responses:")[0]), judgment);
assert.ok(synthesize().includes('Top-level fields: ["choice","reason"]'));

const cases = [
  { name: "committed decision recovery", batch: 4096, run: () => recover().status.length },
  { name: "full review history", batch: 64, run: () => context().length },
  { name: "judge panel evidence", batch: 128, run: () => judge().length },
  { name: "custom synthesis with judgment", batch: 128, run: () => synthesize().length },
];
const samples: number[][] = cases.map(() => []);
let sink = 0;
for (let round = -5; round < 101; round++) {
  for (const [index, { batch, run }] of cases.entries()) {
    const start = Bun.nanoseconds();
    for (let i = 0; i < batch; i++) sink += run();
    const perOp = (Bun.nanoseconds() - start) / batch;
    if (round >= 0) samples[index].push(perOp);
  }
}
for (const [index, { name, batch }] of cases.entries()) {
  const ordered = samples[index].sort((a, b) => a - b);
  console.log({ name, batch, unit: "ns/op", median: ordered[50], p95: ordered[95], iqr: ordered[75] - ordered[25] });
}
console.log({ sink });
