import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { createCli } from "../../src/cli";
import { MAX_REVIEW_ITERATIONS } from "../../src/pipeline";
import { runner } from "./fixtures/cli-runner";
import { SmithersFusionsEngine } from "../../src/engine";
import type { AgentLike } from "../../src/types";

// A single deterministic stub agent serves every role/phase by matching the
// output schema smithers passes to generate(). The review verdict flips to lgtm
// on the second review so the review→fix→review loop terminates.
function makeStubAgentFor(): () => AgentLike {
  let reviewCount = 0;
  const cannedFor = (schema: unknown): unknown => {
    const verdict = {
      lgtm: reviewCount > 0,
      summary: reviewCount > 0 ? "looks good" : "needs work",
      issues: reviewCount > 0 ? [] : [{ severity: "high", description: "handle the edge case" }],
    };
    const candidates: unknown[] = [
      { steps: [{ title: "step one", detail: "do the thing" }], risks: ["risky"], files: ["a.ts"] }, // plan
      { summary: "implemented", changes: [{ file: "a.ts", description: "added thing" }] }, // implementation / fix
      verdict, // reviewVerdict
      { model: "stub", answer: "an answer", confidence: "high" }, // panelResponse
      {
        consensus: ["c"],
        contradictions: [],
        uniqueInsights: [],
        blindSpots: [],
        recommendation: "rec",
        confidence: "high",
      }, // judgment
      { answer: "final", caveats: [] }, // finalAnswer
    ];
    const parse = (schema as { safeParse?: (v: unknown) => { success: boolean } } | undefined)?.safeParse;
    for (const candidate of candidates) {
      if (parse?.(candidate)?.success) {
        if (candidate === verdict) reviewCount += 1;
        return candidate;
      }
    }
    return {};
  };
  const agent = {
    supportsNativeStructuredOutput: true,
    async generate(args?: unknown) {
      const outputSchema = (args as { outputSchema?: unknown } | undefined)?.outputSchema;
      return { output: cannedFor(outputSchema) };
    },
  };
  return (): AgentLike => agent;
}

const dir = `/tmp/of-durable-${process.pid}-${Math.floor(Math.random() * 1e6)}`;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("durable pipeline advances plan→implement→review→fix→review→done across separate engine builds", async () => {
  // A fresh engine per call models a fresh process resuming the same durable run.
  // Reuse one stub closure (its reviewCount must persist) but rebuild the engine each step.
  const sharedAgentFor = makeStubAgentFor();
  const newEngine = () => new SmithersFusionsEngine({ dir, agentFor: sharedAgentFor });
  const config = { panel: ["model/a", "model/b"], judge: "model/judge" };

  // PLAN
  const started = await newEngine().start("add rate limiting", config, "run-1");
  expect(started.phase).toBe("plan");
  expect(started.pendingGate).toBe("plan-gate");
  expect((started.output as { steps: unknown[] }).steps.length).toBeGreaterThan(0);

  // IMPLEMENT
  const implemented = await newEngine().advance("run-1");
  expect(implemented.phase).toBe("implement");
  expect(implemented.pendingGate).toBe("impl-gate");
  expect((implemented.output as { summary: string }).summary).toBeTruthy();

  // REVIEW (first → not lgtm)
  const reviewed = await newEngine().advance("run-1");
  expect(reviewed.phase).toBe("review");
  expect(reviewed.pendingGate).toBe("review-0-gate");
  expect(reviewed.lgtm).toBe(false);

  // FIX
  const fixed = await newEngine().advance("run-1");
  expect(fixed.phase).toBe("fix");
  expect(fixed.pendingGate).toBe("fix-0-gate");

  // REVIEW (second → lgtm)
  const reviewed2 = await newEngine().advance("run-1");
  expect(reviewed2.phase).toBe("review");
  expect(reviewed2.pendingGate).toBe("review-1-gate");
  expect(reviewed2.lgtm).toBe(true);

  // ACKNOWLEDGE final review → done
  const done = await newEngine().advance("run-1");
  expect(done.phase).toBe("done");
  expect(done.pendingGate).toBeNull();
  expect(done.status).toBe("finished");

  // A read-only state() call reports the same terminal state.
  const state = await newEngine().state("run-1");
  expect(state.phase).toBe("done");
}, 60_000);

test("denying a gate through the real engine stops the run (denyNode + onDeny:continue + deriver)", async () => {
  const engine = new SmithersFusionsEngine({ dir, agentFor: makeStubAgentFor() });
  const runId = "run-deny";
  const started = await engine.start("add rate limiting", { panel: ["a"], judge: "j" }, runId);
  expect(started.pendingGate).toBe("plan-gate");

  const denied = await engine.advance(runId, "deny", "not this plan");
  expect(denied.phase).toBe("stopped");
  expect(denied.pendingGate).toBeNull();

  // The stopped state is durable across a fresh engine and a terminal phase
  // cannot be advanced further.
  const reread = await new SmithersFusionsEngine({ dir, agentFor: makeStubAgentFor() }).state(runId);
  expect(reread.phase).toBe("stopped");
  expect(reread.needsResume).toBe(false);
}, 60_000);

test("exhausting the review→fix budget ends in 'exhausted', never a false 'done'", async () => {
  // A stub whose review NEVER reaches lgtm, so the loop runs the full budget.
  const neverLgtm = (): (() => AgentLike) => {
    let changes = 0;
    const cannedFor = (schema: unknown): unknown => {
      const change = { summary: `change ${changes}`, changes: [{ file: "a.ts", description: "x" }] };
      const candidates: unknown[] = [
        { steps: [{ title: "s", detail: "d" }], risks: [], files: ["a.ts"] },
        change,
        { lgtm: false, summary: "still issues", issues: [{ severity: "high", description: "nope" }] },
        { model: "stub", answer: "a", confidence: "high" },
        { consensus: ["c"], contradictions: [], uniqueInsights: [], blindSpots: [], recommendation: "r", confidence: "high" },
        { answer: "final", caveats: [] },
      ];
      const parse = (schema as { safeParse?: (v: unknown) => { success: boolean } } | undefined)?.safeParse;
      for (const c of candidates) {
        if (!parse?.(c)?.success) continue;
        if (c === change) changes += 1;
        return c;
      }
      return {};
    };
    const agent = {
      supportsNativeStructuredOutput: true,
      async generate(args?: unknown) {
        return { output: cannedFor((args as { outputSchema?: unknown } | undefined)?.outputSchema) };
      },
    };
    return () => agent as AgentLike;
  };
  const agentFor = neverLgtm();
  const engine = new SmithersFusionsEngine({ dir, agentFor });
  const runId = "run-exhaust";
  await engine.start("task", { panel: ["a"], judge: "j" }, runId);
  // Leave the final fix for the public review command to approve.
  let st = await engine.state(runId);
  const advance = async (gate: string) => {
    expect(st.pendingGate).toBe(gate);
    // Bound each advance separately so a stalled gate is identified promptly.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out advancing ${gate}`)), 30_000);
    });
    try {
      st = await Promise.race([engine.advance(runId), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
  await advance("plan-gate");
  await advance("impl-gate");
  for (let i = 0; i < MAX_REVIEW_ITERATIONS; i++) {
    await advance(`review-${i}-gate`);
    expect(st.pendingGate).toBe(`fix-${i}-gate`);
    if (i + 1 < MAX_REVIEW_ITERATIONS) await advance(`fix-${i}-gate`);
  }
  const run = runner(createCli({ engine }));
  const response = await run(["review", "--session", runId]);
  st = await engine.state(runId);
  expect(response).toMatchObject({ phase: "exhausted", lgtm: false, verdict: null });
  expect(response.cta.commands[0].command).toBe(`smithers-fusions result --session ${runId}`);
  // Change zero is the implementation. Reopen the database to check that the
  // durable result names the last fix, even when the earlier fixes differ.
  const reopened = runner(createCli({ engine: new SmithersFusionsEngine({ dir, agentFor }) }));
  expect(await reopened(["status", "--session", runId])).toMatchObject({
    phase: "exhausted",
    status: "finished",
    iteration: MAX_REVIEW_ITERATIONS,
    lgtm: false,
    pendingGate: null,
    needsResume: false,
  });
  expect(await reopened(["result", "--session", runId])).toMatchObject({
    phase: "exhausted",
    lgtm: false,
    output: { summary: `change ${MAX_REVIEW_ITERATIONS}` },
  });
  expect(st.phase).toBe("exhausted");
  expect(st.lgtm).toBe(false);
  expect(st.pendingGate).toBeNull();
}, 300_000); // All 34 durable fusions must finish, including on a busy runner.
