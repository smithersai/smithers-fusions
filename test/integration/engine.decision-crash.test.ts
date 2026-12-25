import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { approveNode, denyNode } from "smithers-orchestrator";
import { createCli } from "../../src/cli";
import { SmithersFusionsEngine } from "../../src/engine";
import { buildPipeline } from "../../src/pipeline";
import type { AgentLike } from "../../src/types";

// A gate decision commits before the resumed run writes the gate's output row. A
// process that dies in between must leave a run that still reaches the state an
// uninterrupted run reaches.

const RUN_ID = "run";
const root = mkdtempSync(join(tmpdir(), "of-decision-crash-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function stubAgentFor(lgtm: boolean): () => AgentLike {
  const candidates: unknown[] = [
    { steps: [{ title: "s", detail: "d" }], risks: [], files: ["a.ts"] },
    { summary: "implemented", changes: [{ file: "a.ts", description: "x" }] },
    { lgtm, summary: "verdict", issues: [] },
    { model: "stub", answer: "a", confidence: "high" },
    { consensus: ["c"], contradictions: [], uniqueInsights: [], blindSpots: [], recommendation: "r", confidence: "high" },
  ];
  const agent = {
    supportsNativeStructuredOutput: true,
    async generate(args?: unknown) {
      const schema = (args as { outputSchema?: { safeParse(v: unknown): { success: boolean } } } | undefined)?.outputSchema;
      return { output: candidates.find((c) => schema?.safeParse(c).success) ?? {} };
    },
  };
  return () => agent as AgentLike;
}

const engineIn = (dir: string, lgtm = false) => new SmithersFusionsEngine({ dir, agentFor: stubAgentFor(lgtm) });

/** What `advance()` does first, without the resume that follows it. */
async function commitDecisionOnly(dir: string, gate: string, decision: "approve" | "deny"): Promise<void> {
  const { api, adapter } = buildPipeline(join(dir, `${RUN_ID}.db`), { agentFor: stubAgentFor(false) });
  try {
    const decide = decision === "approve" ? approveNode : denyNode;
    await Effect.runPromise(decide(adapter as never, RUN_ID, gate, 0) as never);
  } finally {
    (api as { db?: { close?: () => void } }).db?.close?.();
  }
}

describe.each([
  { name: "plan", gate: "plan-gate", advances: 0, lgtm: false },
  { name: "implement", gate: "impl-gate", advances: 1, lgtm: false },
  { name: "review with issues", gate: "review-0-gate", advances: 2, lgtm: false },
  { name: "review with LGTM", gate: "review-0-gate", advances: 2, lgtm: true },
  { name: "fix", gate: "fix-0-gate", advances: 3, lgtm: false },
])("a crash right after deciding the $name gate", ({ name, gate, advances, lgtm }) => {
  const atGate = join(root, name);
  let copies = 0;
  const fork = (): string => {
    const dir = `${atGate}-${copies++}`;
    cpSync(atGate, dir, { recursive: true });
    return dir;
  };

  beforeAll(async () => {
    let st = await engineIn(atGate, lgtm).start("task", { panel: ["a"], judge: "j" }, RUN_ID);
    for (let i = 0; i < advances; i++) st = await engineIn(atGate, lgtm).advance(RUN_ID);
    expect(st.pendingGate).toBe(gate);
  }, 60_000);

  // `advance()` defaults to "approve", so "deny, then advance()" also holds that a
  // committed denial never becomes an approval.
  test.each([
    { decision: "approve", recover: "resume" },
    { decision: "approve", recover: "advance" },
    { decision: "deny", recover: "resume" },
    { decision: "deny", recover: "advance" },
  ] as const)("$decision, then $recover()", async ({ decision, recover }) => {
    const uninterrupted = await engineIn(fork(), lgtm).advance(RUN_ID, decision);
    const dir = fork();
    await commitDecisionOnly(dir, gate, decision);
    expect(await engineIn(dir, lgtm)[recover](RUN_ID)).toEqual(uninterrupted);
    expect(await engineIn(dir, lgtm).state(RUN_ID)).toEqual(uninterrupted);
  }, 60_000);
});

test.each([
  { decision: "approve", committed: "approved", phase: "implement" },
  { decision: "deny", committed: "denied", phase: "stopped" },
])("CLI: resume recovers a process killed inside advance($decision)", async ({ decision, committed, phase }) => {
  const dir = join(root, `killed-${decision}`);
  await engineIn(dir).start("task", { panel: ["a"], judge: "j" }, RUN_ID);
  const script = join(import.meta.dir, "fixtures", "decision-crash-step.ts");
  const child = Bun.spawn(["bun", "run", script, dir, RUN_ID, decision], { stdout: "ignore", stderr: "ignore" });
  await child.exited;
  expect(child.signalCode).toBe("SIGKILL");
  const db = new Database(join(dir, `${RUN_ID}.db`), { readonly: true });
  expect(db.query("SELECT status FROM _smithers_approvals").all()).toEqual([{ status: committed }]);
  expect(db.query("SELECT node_id FROM gate").all()).toEqual([]);
  db.close();

  const cli = async (command: string): Promise<unknown> => {
    let out = "";
    const stdout = (s: string) => void (out += s);
    await createCli({ engine: engineIn(dir) }).serve([command, "--session", RUN_ID, "--json"], { stdout, exit: () => {}, env: {} });
    return JSON.parse(out);
  };
  expect(await cli("status")).toMatchObject({ status: "running", pendingGate: null, needsResume: true });
  expect(await cli("implement")).toMatchObject({ code: "NEEDS_RESUME" });
  expect(await cli("resume")).toMatchObject({ phase });
  expect(await cli("status")).toMatchObject({ phase, needsResume: false });
}, 60_000);
