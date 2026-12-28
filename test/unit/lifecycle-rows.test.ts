import { expect, test } from "bun:test";
import { deriveStateFromOutputs, withCommittedDecision } from "../../src/engine";
import { MAX_REVIEW_ITERATIONS } from "../../src/pipeline";

const gate = (prefix: string, approved = true) => ({ nodeId: prefix + "-gate", approved });
const review = (k: number, lgtm = false) => ({ nodeId: "review-" + k + "-synth", lgtm, summary: "review " + k });
const fix = (k: number) => ({ nodeId: "fix-" + k + "-synth", summary: "patch " + k });

function history(n = 0) {
  const rounds = Array.from({ length: n }, (_, k) => k);
  return {
    plan: [{ nodeId: "plan-synth", steps: [] }],
    implementation: [{ nodeId: "impl-synth", summary: "base" }],
    reviewVerdict: rounds.map((k) => review(k)),
    fix: rounds.map(fix),
    gate: [gate("plan"), gate("impl"), ...rounds.flatMap((k) => [gate("review-" + k), gate("fix-" + k)])],
  };
}

type Rows = Parameters<typeof deriveStateFromOutputs>[2];
const state = (rows: Rows, status?: string) => deriveStateFromOutputs("current", status, rows);

test("an orphan approval cannot stand in for a missing plan", () => {
  expect(state({ ...history(1), plan: [] })).toMatchObject({
    phase: "plan", pendingGate: null, output: undefined, needsResume: true,
  });
});

test("a future verdict cannot leapfrog an unacknowledged implementation", () => {
  expect(state({ ...history(), gate: [gate("plan"), gate("review-0")], reviewVerdict: [review(0, true)] }))
    .toMatchObject({ pendingGate: "impl-gate", output: { summary: "base" }, lgtm: null });
});

test("a missing implementation retains the plan for recovery", () => {
  expect(state({ ...history(2), implementation: [] })).toMatchObject({
    phase: "implement", needsResume: true, output: { steps: [] },
  });
});

test("a verdict in a different output table cannot decide review", () => {
  expect(state({ ...history(), judgment: [review(0, true)] })).toMatchObject({
    phase: "review", lgtm: null, output: { summary: "base" },
  });
});

test("an untyped affirmative gate value cannot grant approval", () => {
  expect(state({ ...history(), gate: [{ nodeId: "plan-gate", approved: "true" }] }))
    .toMatchObject({ phase: "stopped", output: { steps: [] } });
});

test("an untyped affirmative verdict cannot skip fixes", () => {
  const rows = history();
  rows.gate.push(gate("review-0"));
  expect(state({ ...rows, reviewVerdict: [{ ...review(0), lgtm: "true" }] }))
    .toMatchObject({ phase: "fix", needsResume: true, lgtm: false });
});

test("denying a positive verdict takes precedence over LGTM", () => {
  const rows = history(1);
  rows.reviewVerdict.push(review(1, true));
  rows.gate.push(gate("review-1", false));
  expect(state(rows)).toMatchObject({
    phase: "stopped", lgtm: true, iteration: 1, needsResume: false, output: { summary: "review 1" },
  });
});

test("denying an issues verdict ignores a speculative fix", () => {
  const rows = history(1);
  rows.gate[2] = gate("review-0", false);
  expect(state(rows)).toMatchObject({ phase: "stopped", lgtm: false, output: { summary: "review 0" } });
});

test("denying a fix surfaces the patch that was refused", () => {
  const rows = history(3);
  rows.gate[5] = gate("fix-1", false);
  expect(state(rows)).toMatchObject({
    phase: "stopped", iteration: 1, output: { summary: "patch 1" }, pendingGate: null, needsResume: false,
  });
});

test("a gap in the fix chain resumes from the associated issues", () => {
  const rows = history(4);
  rows.fix.splice(1, 1);
  expect(state(rows)).toMatchObject({
    phase: "fix", iteration: 1, output: { summary: "review 1" }, needsResume: true,
  });
});

test("row metadata is removed only at the top level", () => {
  const nested = { runId: "related", nodeId: "nested", iteration: 42, __smithersProvenanceSeq: 7 };
  const row = { ...review(0), runId: "old", iteration: 99, __smithersProvenanceSeq: 0, evidence: [nested] };
  const result = state({ ...history(), reviewVerdict: [row] });
  expect(result.runId).toBe("current");
  expect(result.iteration).toBe(0);
  expect(result.output).toEqual({ summary: "review 0", lgtm: false, evidence: [nested] });
  expect(row.runId).toBe("old");
  expect(row.__smithersProvenanceSeq).toBe(0);
});

test("an ended runtime between review rounds cannot be resumed", () => {
  for (const status of ["finished", "failed", "cancelled"]) {
    expect(state(history(2), status)).toMatchObject({
      status: "failed", phase: "review", iteration: 2, needsResume: false, output: { summary: "patch 1" },
    });
  }
});

test("a cancelled approval cannot be revived by a delayed decision", () => {
  const result = state({ ...history(), reviewVerdict: [review(0)] }, "cancelled");
  expect(result.status).toBe("cancelled");
  expect(withCommittedDecision(result, "denied")).toBe(result);
});

test("a runtime failure remains visible even with an accepted verdict", () => {
  const rows = history(1);
  rows.reviewVerdict[0] = review(0, true);
  expect(state(rows, "failed")).toMatchObject({ phase: "done", status: "failed", needsResume: false });
});

test("a stale waiting status between tasks reflects recoverable work", () => {
  expect(state(history(3), "waiting-approval")).toMatchObject({
    phase: "review", status: "running", pendingGate: null, needsResume: true,
  });
});

test("the last approved fix is inspectable at exhaustion", () => {
  const n = MAX_REVIEW_ITERATIONS;
  expect(state(history(n))).toMatchObject({
    phase: "exhausted", output: { summary: "patch " + (n - 1) }, needsResume: false, status: "finished",
  });
});

test("every round allows a final positive verdict before budget exhaustion", () => {
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
    const rows = history(k);
    rows.reviewVerdict.push(review(k, true));
    rows.gate.push(gate("review-" + k));
    expect(state(rows)).toMatchObject({ phase: "done", iteration: k, output: { summary: "review " + k } });
  }
});

test("row ordering and auxiliary task outputs never change the recovered frontier", () => {
  for (let k = 0; k <= MAX_REVIEW_ITERATIONS; k++) {
    const rows = history(k);
    const reordered = Object.fromEntries(Object.entries(rows).map(([name, entries]) => [
      name, [{ nodeId: "panelist-a" }, ...entries.slice().reverse(), { nodeId: "judge" }],
    ]));
    expect(state(reordered)).toEqual(state(rows));
  }
});

test("decision recovery is idempotent and preserves the payload at every review and fix gate", () => {
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
    const rows = history(k + 1);
    for (const stage of ["fix", "review"]) {
      rows.gate.pop();
      const pending = state(rows);
      expect(pending.pendingGate).toBe(stage + "-" + k + "-gate");
      for (const decision of ["approved", "denied"]) {
        const recovered = withCommittedDecision(pending, decision);
        expect(recovered).toEqual({ ...pending, status: "running", pendingGate: null, needsResume: true });
        expect(withCommittedDecision(recovered, decision)).toBe(recovered);
      }
    }
  }
});
