import { expect, test } from "bun:test";
import { FusionError } from "../../src/errors";
import { createCli, type CliDeps } from "../../src/cli";
import type { EngineState, SmithersFusionsEngine } from "../../src/engine";
import { runner } from "../integration/fixtures/cli-runner";

const session = ["--session", "case1"];
const models = ["--panel", " alpha, ,beta,alpha, ", "--judge", " local "];
const judgment = {
  consensus: ["agree"], contradictions: [{ topic: "price", positions: ["high", "low"] }],
  uniqueInsights: [{ model: "alpha", insight: "seasonal" }], blindSpots: ["tax"],
  recommendation: "wait", confidence: "medium" as const,
};
const raw = {
  answer: ' { "literal": true } ', status: "finished" as const, judgment,
  panel: [{ model: "alpha", answer: "A" }, { model: "alpha", answer: "B", confidence: "low" as const }],
};

function pending(phase: EngineState["phase"], overrides: Partial<EngineState> = {}): EngineState {
  return {
    runId: "case1", phase, status: "waiting-approval", pendingGate: phase + "-gate", iteration: 0,
    needsResume: false, lgtm: null, output: { summary: phase }, ...overrides,
  };
}

const plan = pending("plan", { output: { steps: [], files: [], risks: [] } });
const implementation = pending("implement", { pendingGate: "impl-gate" });
const issues = pending("review", { pendingGate: "review-0-gate", lgtm: false, output: { issues: ["typo"] } });
const fix = pending("fix", { pendingGate: "fix-0-gate", lgtm: false, output: { summary: "corrected" } });
const accepted = pending("review", { pendingGate: "review-1-gate", iteration: 1, lgtm: true, output: { summary: "clear" } });
const done = { ...accepted, phase: "done" as const, pendingGate: null, status: "finished" };
const exhausted = { ...fix, phase: "exhausted" as const, pendingGate: null, status: "finished", iteration: 16 };
const stopped = { ...issues, phase: "stopped" as const, pendingGate: null, status: "finished" };
const interrupted = { ...implementation, status: "running", pendingGate: null, needsResume: true };

function scenario(initial: EngineState, ...transitions: EngineState[]) {
  let current = initial;
  const calls: unknown[][] = [];
  function transition(action: string, args: unknown[]) {
    calls.push([action, ...args]);
    const next = transitions.shift();
    if (!next) throw new Error("Unexpected " + action);
    return current = next;
  }
  const engine = {
    dbPathFor(id: string) {
      if (id !== "case1") throw new Error("unknown session");
      return import.meta.path;
    },
    async start(...args: unknown[]) { calls.push(["start", ...args]); return current; },
    async state(id: string) { calls.push(["state", id]); return current; },
    async advance(...args: unknown[]) { return transition("advance", args); },
    async resume(...args: unknown[]) { return transition("resume", args); },
  } as unknown as SmithersFusionsEngine;
  const fuseRaw: CliDeps["fuseRaw"] = async (config) => {
    calls.push(["fuse", config]);
    return raw;
  };
  const run = runner(createCli({ engine, fuseRaw }));
  return { run, calls, command: (name: string) => run([name, ...session]) };
}

test("fuse passes ordered repeated labels, removes empty entries, and trims judge", async () => {
  const { run, calls } = scenario(plan);
  await run(["fuse", "two words", ...models]);
  expect(calls).toEqual([["fuse", { prompt: "two words", panel: ["alpha", "beta", "alpha"], judge: "local" }]]);
});

test("fuse preserves nested judgment evidence without leaking the runtime status", async () => {
  const data = await scenario(plan).run(["fuse", "cost", ...models]);
  expect(data.judgment).toEqual(judgment);
  expect(data.status).toBeUndefined();
});

test("fuse serializes two responses bearing the same label without collapsing either", async () => {
  const data = await scenario(plan).run(["fuse", "respond", ...models]);
  expect(data.panel).toEqual(raw.panel);
});

test("JSON-looking answer text stays a literal string on the wire", async () => {
  expect((await scenario(plan).run(["fuse", "literal", ...models])).answer).toBe(raw.answer);
});

test("plan sends the named session and normalized model configuration together", async () => {
  const { run, calls } = scenario(plan);
  await run(["plan", "do it", ...models, ...session]);
  expect(calls).toEqual([["start", "do it", { panel: ["alpha", "beta", "alpha"], judge: "local" }, "case1"]]);
});

test("status reports a pending second review without acknowledging it or disclosing its payload", async () => {
  const { command, calls } = scenario(accepted);
  const data = await command("status");
  expect(data).toMatchObject({ iteration: 1, pendingGate: "review-1-gate", lgtm: true, needsResume: false });
  expect(data.output).toBeUndefined();
  expect(calls).toEqual([["state", "case1"]]);
});

test("interrupted status preserves null gate and unknown verdict", async () => {
  expect(await scenario(interrupted).command("status")).toMatchObject({
    phase: "implement", pendingGate: null, lgtm: null, needsResume: true, status: "running",
  });
});

test("result can inspect the last output of a failed run without recovery", async () => {
  const { command, calls } = scenario({ ...issues, status: "failed" });
  const data = await command("result");
  expect(data.output).toEqual(issues.output);
  expect(data.pendingGate).toBeUndefined();
  expect(calls).toEqual([["state", "case1"]]);
});

test("review of the last fix does not fabricate a verdict or schedule another fix", async () => {
  const { command, calls } = scenario({ ...fix, iteration: 15, pendingGate: "fix-15-gate" }, exhausted);
  const data = await command("review");
  expect(data).toMatchObject({ phase: "exhausted", lgtm: false, verdict: null });
  expect(data.cta.commands[0].command).toBe("smithers-fusions result --session case1");
  expect(calls).toEqual([["state", "case1"], ["advance", "case1"]]);
});

test("resume leaves a negative verdict pending for fix", async () => {
  const { command, calls } = scenario(interrupted, issues);
  const data = await command("resume");
  expect(data.cta.commands[0].command).toBe("smithers-fusions fix --session case1");
  expect(calls).toEqual([["resume", "case1"]]);
});

test("recovery that completes a denial routes directly to inspection", async () => {
  const data = await scenario(interrupted, stopped).command("resume");
  expect(data.phase).toBe("stopped");
  expect(data.cta.commands[0].command).toBe("smithers-fusions result --session case1");
});

test("resume cannot auto-ack a positive verdict with no pending gate", async () => {
  const { command, calls } = scenario(interrupted, { ...accepted, pendingGate: null, needsResume: true, status: "running" });
  const data = await command("resume");
  expect(data.cta.commands[0].command).toBe("smithers-fusions resume --session case1");
  expect(calls).toEqual([["resume", "case1"]]);
});

test("reject forwards the complete multiline decision note", async () => {
  const { run, calls } = scenario(issues, stopped);
  const note = "Wait for review\n再確認";
  await run(["reject", ...session, "--note", note]);
  expect(calls).toEqual([["state", "case1"], ["advance", "case1", "deny", note]]);
});

test("reject after interruption explains how to recover without issuing a denial", async () => {
  const { command, calls } = scenario(interrupted);
  const data = await command("reject");
  expect(data).toMatchObject({ code: "NEEDS_RESUME", retryable: true });
  expect(data.cta.commands[0].command).toBe("smithers-fusions resume --session case1");
  expect(calls).toEqual([["state", "case1"]]);
});

test("a failed gate cannot be rejected even when its row is still visible", async () => {
  const { command, calls } = scenario({ ...issues, status: "failed" });
  expect(await command("reject")).toMatchObject({ code: "FUSION_FAILED", retryable: false });
  expect(calls).toEqual([["state", "case1"]]);
});

test("missing resume target is detected before invoking recovery", async () => {
  const { run, calls } = scenario(plan);
  expect(await run(["resume", "--session", "absent"])).toMatchObject({ code: "SESSION_NOT_FOUND", retryable: false });
  expect(calls).toEqual([]);
});

test("a second review of an outstanding negative verdict must direct the user to fix", async () => {
  const { command, calls } = scenario(issues);
  const data = await command("review");
  expect(data.code).toBe("WRONG_PHASE");
  expect(data.cta.commands[0].command).toBe("smithers-fusions fix --session case1");
  expect(calls).toEqual([["state", "case1"]]);
});

test("every terminal phase is read-only for all gate decisions", async () => {
  for (const terminal of [done, stopped, exhausted]) {
    for (const action of ["reject", "implement", "review", "fix"]) {
      const { command, calls } = scenario(terminal);
      const data = await command(action);
      expect(data).toMatchObject({ code: "RUN_TERMINAL", retryable: false });
      expect(data.cta.commands[0].command).toBe("smithers-fusions result --session case1");
      expect(calls).toEqual([["state", "case1"]]);
    }
  }
});

test("offline CLI journey from named plan through a corrective round to acceptance", async () => {
  const { run, command, calls } = scenario(plan, implementation, issues, fix, accepted, done);
  expect((await run(["plan", "correct", ...models, ...session])).plan).toEqual(plan.output);
  expect((await command("implement")).implementation).toEqual(implementation.output);
  expect((await command("review")).verdict).toEqual(issues.output);
  expect((await command("fix")).fix).toEqual(fix.output);
  const last = await command("review");
  expect(last).toMatchObject({ phase: "done", lgtm: true, verdict: accepted.output });
  expect((await command("result")).output).toEqual(accepted.output);
  expect(calls.filter(([name]) => name === "advance")).toHaveLength(5);
});

test("offline CLI journey preserves denied work and blocks a later fix", async () => {
  const { command } = scenario(implementation, issues, stopped);
  expect((await command("review")).lgtm).toBe(false);
  expect((await command("reject")).phase).toBe("stopped");
  expect((await command("fix")).code).toBe("RUN_TERMINAL");
  expect((await command("result")).output).toEqual(issues.output);
});

test("offline CLI journey resumes a lost implementation without repeating its approval", async () => {
  const { command, calls } = scenario(plan, interrupted, implementation, accepted, done);
  expect((await command("implement")).code).toBe("NEEDS_RESUME");
  expect((await command("status")).needsResume).toBe(true);
  expect((await command("resume")).phase).toBe("implement");
  expect((await command("review")).phase).toBe("done");
  expect(calls.filter(([name]) => name !== "state").map(([name]) => name))
    .toEqual(["advance", "resume", "advance", "advance"]);
});

test("cancelled runs never approve, reject, or acknowledge even a stranded LGTM", async () => {
  const cancelled = { ...accepted, status: "cancelled" };
  for (const name of ["implement", "review", "fix", "reject", "resume"]) {
    const { command, calls } = scenario(cancelled, cancelled);
    const data = await command(name);
    expect(data).toMatchObject({ code: "RUN_CANCELLED", retryable: false });
    expect(data.cta.commands[0].command).toBe("smithers-fusions result --session case1");
    expect(calls.some(([action]) => action === "advance")).toBe(false);
  }
});

test("cancellation during planning, gate decisions or LGTM acknowledgement is terminal", async () => {
  const cancelled = { ...accepted, status: "cancelled", pendingGate: null };
  const started = await scenario(cancelled).run(["plan", "do it", ...models, ...session]);
  expect(started.code).toBe("RUN_CANCELLED");
  for (const [cmd, initial] of [["implement", plan], ["review", implementation], ["reject", issues],
      ["fix", issues], ["review", accepted]] as const) {
    expect((await scenario(initial, cancelled).command(cmd)).code).toBe("RUN_CANCELLED");
  }
  expect((await scenario(interrupted, accepted, cancelled).command("resume")).code).toBe("RUN_CANCELLED");
});

test("result distinguishes a failed phase without output from a valid current synthesis", async () => {
  const failed = { ...issues, status: "failed", pendingGate: null, lgtm: null, output: undefined };
  const { command } = scenario(failed);
  expect(await command("result")).toMatchObject({ phase: "review", status: "failed", output: null });
  expect(await command("status")).toMatchObject({ status: "failed", hasOutput: false, terminal: true });
  expect(await scenario(accepted).command("status")).toMatchObject({ hasOutput: true, terminal: false });
});

test("fuse forwards warnings in the JSON response", async () => {
  const warnings = ["No valid judgment. Using an empty judgment."];
  const run = runner(createCli({ fuseRaw: async () => ({ ...raw, warnings }) }));
  expect((await run(["fuse", "prompt", ...models])).warnings).toEqual(warnings);
});

test.each(["failed", "cancelled"] as const)("fuse with %s status cannot claim an answer", async (status) => {
  const run = runner(createCli({ fuseRaw: async () => ({ ...raw, status }) }));
  const data = await run(["fuse", "prompt", ...models]);
  expect(data.code).toBe(status === "cancelled" ? "RUN_CANCELLED" : "FUSION_FAILED");
  expect(data.answer).toBeUndefined();
});

test("synthesis failures only surface the public recovery message", async () => {
  const run = runner(createCli({
    fuseRaw: async () => { throw new FusionError("Check model configuration.", { cause: new Error("private-canary") }); },
  }));
  const data = await run(["fuse", "prompt", ...models]);
  expect(data).toMatchObject({ code: "FUSION_FAILED", message: "Check model configuration.", retryable: false });
  expect(JSON.stringify(data)).not.toContain("private-canary");
});
