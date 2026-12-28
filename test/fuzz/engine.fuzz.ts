/**
 * Driver-liveness fuzz of `deriveStateFromOutputs`.
 *
 * Plays the role of the agent driving the CLI: derive the state, then do the
 * one thing that state asks for (decide the pending gate, or let the pending
 * fusion write its synthesizer row), and repeat. Every walk must reach a
 * terminal phase without ever revisiting a state.
 */
import { deriveStateFromOutputs, isTerminalPhase, withCommittedDecision, type EngineState } from "../../src/engine";
import { MAX_REVIEW_ITERATIONS } from "../../src/pipeline";
import type { Rng } from "../../verify/diff/prng";
import { check, type FuzzReport, type FuzzTarget } from "./harness";

type Row = Record<string, unknown> & { nodeId?: string };
type Outs = Record<string, Row[]>;

const MAX_GATES = 2 + 2 * MAX_REVIEW_ITERATIONS;
/** Each gate is preceded by one fusion; one extra derive observes the terminal state. */
const MAX_STEPS = 2 * MAX_GATES + 1;

function checkState(st: EngineState, outs: Outs): number {
  const waiting = st.pendingGate !== null;
  const terminal = isTerminalPhase(st.phase);
  check([waiting, st.needsResume, terminal].filter(Boolean).length === 1, "state is not exactly one of waiting/resumable/terminal", st);
  check(st.iteration >= 0 && st.iteration <= MAX_REVIEW_ITERATIONS, "iteration out of range", st);
  check(st.phase !== "done" || st.lgtm === true, "done without lgtm", st);
  check(st.phase !== "exhausted" || (st.lgtm === false && st.iteration === MAX_REVIEW_ITERATIONS), "exhausted reported as success", st);
  check(st.phase !== "fix" || st.lgtm === false, "fix phase with a non-false lgtm", st);
  check(!waiting || st.status === "waiting-approval", "pending gate without waiting-approval status", st);
  check(!st.needsResume || st.status === "running", "resumable state without running status", st);
  if (waiting) check(!outs.gate!.some((row) => row.nodeId === st.pendingGate), "pending gate already has a decision row", st);
  if (st.output !== undefined) {
    const payload = st.output;
    check(
      typeof payload === "object" && payload !== null &&
        ["runId", "nodeId", "iteration", "__smithersProvenanceSeq"].every((key) => !Object.hasOwn(payload, key)),
      "durable metadata reached public output",
      st,
    );
  }
  return 7 + Number(waiting) + Number(st.output !== undefined);
}

function walk(r: Rng, lgtmRate: number, denyRate: number): number {
  const outs: Outs = { plan: [], implementation: [], reviewVerdict: [], fix: [], gate: [], panelResponse: [], judgment: [] };
  const seen = new Set<string>();
  let checks = 0;
  let denied = false;
  let gates = 0;
  for (let stepIndex = 0; stepIndex <= MAX_STEPS; stepIndex++) {
    const st = deriveStateFromOutputs("run", undefined, outs);
    checks += checkState(st, outs);
    const key = `${st.phase}|${st.pendingGate}|${st.iteration}|${st.needsResume}`;
    check(!seen.has(key), "the walk revisited a state (no progress)", { key, st });
    seen.add(key);
    checks++;
    if (isTerminalPhase(st.phase)) {
      check(denied === (st.phase === "stopped"), "stopped must mean exactly: a gate was denied", st);
      const fixesApproved = outs.gate!.filter((row) => /^fix-\d+-gate$/.test(row.nodeId ?? "") && row.approved === true).length;
      check((st.phase === "exhausted") === (fixesApproved === MAX_REVIEW_ITERATIONS && !denied && st.lgtm !== true), "exhausted must mean exactly: every fix approved, never lgtm", st);
      check(gates <= MAX_GATES, "more gates than the pipeline can render", { gates });
      return checks + 3;
    }
    if (st.pendingGate !== null) {
      const approve = !r.bool(denyRate);
      // The decision commits before its row exists; a crash there must be resumable.
      const committed = withCommittedDecision(st, approve ? "approved" : "denied");
      check(committed.needsResume, "a committed decision left its gate pending", committed);
      checks += checkState(committed, outs) + 1;
      outs.gate!.push({ nodeId: st.pendingGate, approved: approve });
      gates++;
      if (!approve) {
        denied = true;
        const after = deriveStateFromOutputs("run", undefined, outs);
        check(after.phase === "stopped" && after.pendingGate === null && !after.needsResume, "a denial did not stop the run", after);
        checks++;
      } else {
        const after = deriveStateFromOutputs("run", undefined, outs);
        check(after.pendingGate !== st.pendingGate, "approving a gate left it pending", after);
        checks++;
      }
      continue;
    }
    // needsResume: the pending fusion runs and persists its synthesizer row.
    const meta = { runId: "run", iteration: 0, __smithersProvenanceSeq: stepIndex };
    switch (st.phase) {
      case "plan":
        outs.plan!.push({ ...meta, nodeId: "plan-synth", steps: [] });
        break;
      case "implement":
        outs.implementation!.push({ ...meta, nodeId: "impl-synth", summary: "" });
        break;
      case "review":
        outs.reviewVerdict!.push({ ...meta, nodeId: `review-${st.iteration}-synth`, lgtm: r.bool(lgtmRate) });
        break;
      case "fix":
        outs.fix!.push({ ...meta, nodeId: `fix-${st.iteration}-synth`, summary: "" });
        break;
      default:
        check(false, "resumable state in a phase with no fusion", st);
    }
  }
  check(false, `walk did not terminate within ${MAX_STEPS} steps`);
  return checks;
}

export const target: FuzzTarget = {
  name: "engine-driver-walk",
  attacks: "deriveStateFromOutputs: termination, progress, phase/gate/status invariants and public output fields",
  iterations: 60_000,
  run(r, iterations): FuzzReport {
    let checks = 0;
    for (let i = 0; i < iterations; i++) {
      // Sweep from "always LGTM, never deny" to "never LGTM" (forces exhaustion).
      const lgtmRate = r.pick([0, 0.02, 0.1, 0.5, 1]);
      const denyRate = r.pick([0, 0, 0.01, 0.1]);
      checks += walk(r, lgtmRate, denyRate);
    }
    return { iterations, checks };
  },
};
