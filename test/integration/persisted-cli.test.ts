import { expect, test } from "bun:test";
import { Effect } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { denyNode, runWorkflow } from "smithers-orchestrator";
import { jsx, jsxs } from "smithers-orchestrator/jsx-runtime";
import { resolveAgent } from "../../src/agents";
import { SmithersFusionsEngine } from "../../src/engine";
import { buildPipeline } from "../../src/pipeline";
import { useWorkflowTimeout } from "../setup";

useWorkflowTimeout();

// Use a Smithers static task to write a real typed plan, without any model process or
// credentials. Each invocation opens a fresh pipeline and closes it before the CLI reads.
async function checkpoint(dir: string, runId: string, stage: "start" | "deny" | "resume") {
  const engine = new SmithersFusionsEngine({ dir });
  const { api, adapter } = buildPipeline(engine.dbPathFor(runId), { agentFor: (id) => resolveAgent(id) });
  try {
    if (stage === "deny") {
      await Effect.runPromise(denyNode(adapter as never, runId, "plan-gate", 0, "Keep current behavior") as never);
      return;
    }
    const workflow = api.smithers(() =>
      jsx(api.Workflow, {
        name: "persisted-plan",
        children: jsxs(api.Sequence, {
          children: [
            jsx(api.Task, { id: "plan-synth", output: api.outputs.plan, children: plan }),
            jsx(api.Approval, {
              id: "plan-gate",
              output: api.outputs.gate,
              request: { title: "Accept the plan?" },
              onDeny: "continue",
            }),
          ],
        }),
      }),
    );
    const resume = stage === "resume";
    const input = resume ? {} : { task: "Review", panel: [], judge: "" };
    const result: { status: string } = await Effect.runPromise(
      runWorkflow(workflow as never, { input, runId, resume, logDir: join(dir, "logs") }) as never,
    );
    expect(result.status).toBe(resume ? "finished" : "waiting-approval");
  } finally {
    (api.db as { close?: () => void }).close?.();
  }
}

const plan = {
  steps: [
    { title: "Inspect 🗂", detail: '{"nested":[null,4]}' },
    { title: "null", detail: "line one\nline two" },
  ],
  risks: ["[]", "false", '"quoted"', "003", ""],
  files: ["src/a.ts", "docs/雪.md"],
};

test("fresh CLI readers preserve typed plan data and the committed denial across the resume boundary", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-persisted-cli-"));
  const session = "saved-plan";
  const cli = (command: string, success = true) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../src/bin.ts"), command, "--session", session, "--json"], {
      env: { ...process.env, SMITHERS_FUSIONS_DIR: dir, SMITHERS_HOME: dir },
      timeout: 20_000,
    });
    expect(result.success, result.stderr.toString()).toBe(success);
    return JSON.parse(result.stdout.toString());
  };
  try {
    await checkpoint(dir, session, "start");
    const common = { session, iteration: 0, lgtm: null, hasOutput: true };
    expect(cli("status")).toMatchObject({
      ...common, phase: "plan", status: "waiting-approval", pendingGate: "plan-gate", terminal: false, needsResume: false,
    });
    expect(cli("result").output).toEqual(plan);

    await checkpoint(dir, session, "deny");
    expect(cli("status")).toMatchObject({
      ...common, phase: "plan", status: "running", pendingGate: null, terminal: false, needsResume: true,
    });
    expect(cli("reject", false).code).toBe("NEEDS_RESUME");
    expect(cli("result").output).toEqual(plan);

    await checkpoint(dir, session, "resume");
    expect(cli("status")).toMatchObject({
      ...common, phase: "stopped", status: "finished", pendingGate: null, terminal: true, needsResume: false,
    });
    expect(cli("reject", false).code).toBe("RUN_TERMINAL");
    expect(cli("result")).toMatchObject({ session, phase: "stopped", status: "finished", output: plan });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
