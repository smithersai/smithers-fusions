import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SmithersFusionsEngine, assertSafeRunId, deriveStateFromOutputs, withCommittedDecision } from "../../src/engine";
import { MAX_REVIEW_ITERATIONS } from "../../src/pipeline";

type Row = Record<string, unknown> & { nodeId?: string };
type Outputs = Record<string, Row[] | undefined>;

const planRow = { nodeId: "plan-synth", steps: [{ title: "step", detail: "d" }], risks: [], files: [] };
const implRow = { nodeId: "impl-synth", summary: "impl", changes: [] };
const review = (k: number, lgtm: boolean): Row => ({ nodeId: `review-${k}-synth`, lgtm, summary: "r", issues: [] });
const fixRow = (k: number): Row => ({ nodeId: `fix-${k}-synth`, summary: "fix", changes: [] });
const gate = (nodeId: string, approved: boolean): Row => ({ nodeId, approved });

const derive = (outs: Outputs) => deriveStateFromOutputs("run-1", "waiting-approval", outs);

describe("deriveStateFromOutputs", () => {
  test("defaults durable storage to the smithers-fusions names", () => {
    const prevSmithers = process.env.SMITHERS_FUSIONS_DIR;
    delete process.env.SMITHERS_FUSIONS_DIR;
    try {
      expect(new SmithersFusionsEngine().dir).toBe(".smithers-fusions");
      process.env.SMITHERS_FUSIONS_DIR = "/tmp/smithers-fusions-env";
      expect(new SmithersFusionsEngine().dir).toBe("/tmp/smithers-fusions-env");
    } finally {
      if (prevSmithers === undefined) delete process.env.SMITHERS_FUSIONS_DIR;
      else process.env.SMITHERS_FUSIONS_DIR = prevSmithers;
    }
  });

  test("no outputs → plan phase, no gate", () => {
    expect(derive({})).toMatchObject({ phase: "plan", pendingGate: null, lgtm: null, output: undefined });
  });

  test("plan synthesized but not gated → pending plan-gate", () => {
    expect(derive({ plan: [planRow] })).toMatchObject({ phase: "plan", pendingGate: "plan-gate" });
  });

  test("needsResume: true for a mid-flight phase with no pending gate, false otherwise", () => {
    // Impl approved but no implementation output yet → in-flight, must resume.
    expect(
      derive({ plan: [planRow], gate: [gate("plan-gate", true)] }),
    ).toMatchObject({ phase: "implement", pendingGate: null, needsResume: true });
    // Sitting at a gate → nothing to resume.
    expect(derive({ plan: [planRow] })).toMatchObject({ pendingGate: "plan-gate", needsResume: false });
    // Terminal → nothing to resume.
    expect(
      derive({ plan: [planRow], gate: [gate("plan-gate", false)] }),
    ).toMatchObject({ phase: "stopped", needsResume: false });
  });

  test("status reflects the lifecycle, never the fabricated 'loaded' placeholder", () => {
    expect(derive({}).status).not.toBe("loaded");
    expect(derive({ plan: [planRow] }).status).toBe("waiting-approval");
    const doneOuts = {
      plan: [planRow],
      implementation: [implRow],
      reviewVerdict: [review(0, true)],
      gate: [gate("plan-gate", true), gate("impl-gate", true), gate("review-0-gate", true)],
    };
    expect(deriveStateFromOutputs("r", "finished", doneOuts).status).toBe("finished");
  });

  test("output strips run/node/iteration metadata", () => {
    const out = derive({ plan: [{ ...planRow, runId: "x", iteration: 3 }] }).output as Record<string, unknown>;
    expect(out).not.toHaveProperty("nodeId");
    expect(out).not.toHaveProperty("runId");
    expect(out).not.toHaveProperty("iteration");
    expect(out).toMatchObject({ steps: planRow.steps });
  });

  test("plan gate denied → stopped", () => {
    expect(derive({ plan: [planRow], gate: [gate("plan-gate", false)] })).toMatchObject({ phase: "stopped" });
  });

  test("plan approved, no implementation yet → implement phase", () => {
    expect(derive({ plan: [planRow], gate: [gate("plan-gate", true)] })).toMatchObject({
      phase: "implement",
      pendingGate: null,
    });
  });

  test("implementation synthesized → pending impl-gate", () => {
    const outs = { plan: [planRow], implementation: [implRow], gate: [gate("plan-gate", true)] };
    expect(derive(outs)).toMatchObject({ phase: "implement", pendingGate: "impl-gate" });
  });

  test("impl gate denied → stopped", () => {
    const outs = {
      plan: [planRow],
      implementation: [implRow],
      gate: [gate("plan-gate", true), gate("impl-gate", false)],
    };
    expect(derive(outs)).toMatchObject({ phase: "stopped" });
  });

  test("impl approved, review produced → pending review-0-gate carrying lgtm", () => {
    const outs = {
      plan: [planRow],
      implementation: [implRow],
      reviewVerdict: [review(0, false)],
      gate: [gate("plan-gate", true), gate("impl-gate", true)],
    };
    expect(derive(outs)).toMatchObject({ phase: "review", pendingGate: "review-0-gate", lgtm: false, iteration: 0 });
  });

  test("review LGTM acknowledged → done", () => {
    const outs = {
      plan: [planRow],
      implementation: [implRow],
      reviewVerdict: [review(0, true)],
      gate: [gate("plan-gate", true), gate("impl-gate", true), gate("review-0-gate", true)],
    };
    expect(derive(outs)).toMatchObject({ phase: "done", lgtm: true });
  });

  test("review found issues, acknowledged → fix phase", () => {
    const outs = {
      plan: [planRow],
      implementation: [implRow],
      reviewVerdict: [review(0, false)],
      gate: [gate("plan-gate", true), gate("impl-gate", true), gate("review-0-gate", true)],
    };
    expect(derive(outs)).toMatchObject({ phase: "fix", lgtm: false });
  });

  test("second review LGTM after a fix → done", () => {
    const outs = {
      plan: [planRow],
      implementation: [implRow],
      reviewVerdict: [review(0, false), review(1, true)],
      fix: [fixRow(0)],
      gate: [
        gate("plan-gate", true),
        gate("impl-gate", true),
        gate("review-0-gate", true),
        gate("fix-0-gate", true),
        gate("review-1-gate", true),
      ],
    };
    expect(derive(outs)).toMatchObject({ phase: "done", lgtm: true, iteration: 1 });
  });

  test("exhausting the review→fix budget without LGTM → exhausted, NOT a false done", () => {
    const reviewVerdict: Row[] = [];
    const fix: Row[] = [];
    const gates: Row[] = [gate("plan-gate", true), gate("impl-gate", true)];
    for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
      reviewVerdict.push(review(k, false));
      fix.push(fixRow(k));
      gates.push(gate(`review-${k}-gate`, true));
      gates.push(gate(`fix-${k}-gate`, true));
    }
    const state = derive({ plan: [planRow], implementation: [implRow], reviewVerdict, fix, gate: gates });
    expect(state.phase).toBe("exhausted");
    expect(state.lgtm).toBe(false);
    expect(state.phase).not.toBe("done");
  });
});

describe("withCommittedDecision", () => {
  const atGate = derive({ plan: [planRow] });

  test("a decided gate with no row yet is resumable, not pending", () => {
    for (const decision of ["approved", "denied"]) {
      expect(withCommittedDecision(atGate, decision)).toEqual({ ...atGate, status: "running", pendingGate: null, needsResume: true });
    }
  });

  test("an undecided gate and a failed run keep their state", () => {
    for (const status of [undefined, "requested"]) expect(withCommittedDecision(atGate, status)).toBe(atGate);
    const failed = deriveStateFromOutputs("run-1", "failed", { plan: [planRow] });
    expect(withCommittedDecision(failed, "approved")).toBe(failed);
  });
});

describe("run id guard (regression: `--session ../../x` escaped the run directory)", () => {
  const engine = new SmithersFusionsEngine({ dir: "/tmp/smithers-fusions-run-id-guard" });

  test("rejects ids that would leave the run directory", () => {
    for (const id of ["../x", "a/b", "..\\x", "/etc/passwd", "a\0b", ""]) {
      expect(() => engine.dbPathFor(id)).toThrow(/Invalid run id/);
      expect(() => assertSafeRunId(id)).toThrow(/Invalid run id/);
    }
  });

  test("keeps every accepted id directly inside the run directory", () => {
    for (const id of ["sf-123", "wrong-phase", "..", "a.b", "run 1", "日本"]) {
      expect(engine.dbPathFor(id)).toBe(`/tmp/smithers-fusions-run-id-guard/${id}.db`);
    }
  });

  test("start() refuses an escaping id before creating anything", async () => {
    await expect(engine.start("task", { panel: ["a"], judge: "j" }, "../escape")).rejects.toThrow(/Invalid run id/);
  });
});

describe("durable session setup", () => {
  for (const action of ["state", "advance", "resume"] as const) {
    test(`${action} cannot create a missing session`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "sf-missing-"));
      try {
        const engine = new SmithersFusionsEngine({ dir });
        await expect(engine[action]("unused")).rejects.toThrow(/not found/i);
        expect(existsSync(engine.dbPathFor("unused"))).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  for (const missing of ["panel-b", "judge", "synthesizer"]) {
    test(`failure to resolve ${missing} leaves the session available`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "sf-setup-"));
      try {
        const engine = new SmithersFusionsEngine({
          dir,
          agentFor(id) {
            if (id === missing) throw new Error(`unknown model ${id}`);
            return { async generate() { throw new Error("generation before setup"); } };
          },
        });
        const config = { panel: ["panel-a", "panel-b"], judge: "judge", synthesizer: "synthesizer" };
        await expect(engine.start("task", config, "retry")).rejects.toThrow(`unknown model ${missing}`);
        expect(existsSync(engine.dbPathFor("retry"))).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
