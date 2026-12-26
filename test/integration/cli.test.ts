import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { runner } from "./fixtures/cli-runner";
import { createCli } from "../../src/cli";
import { SmithersFusionsEngine } from "../../src/engine";
import type { FuseResult } from "../../src/fusion";
import type { Judgment } from "../../src/schemas";
import type { AgentLike } from "../../src/types";

function makeStubAgentFor({ invalidPlan = false } = {}): () => AgentLike {
  let reviewCount = 0;
  const cannedFor = (schema: unknown): unknown => {
    const verdict = {
      lgtm: reviewCount > 0,
      summary: reviewCount > 0 ? "looks good" : "needs work",
      issues: reviewCount > 0 ? [] : [{ severity: "high", description: "handle the edge case" }],
    };
    const candidates: unknown[] = [
      { steps: [{ title: "step one", detail: "do the thing" }], risks: ["risky"], files: ["a.ts"] },
      { summary: "implemented", changes: [{ file: "a.ts", description: "added thing" }] },
      verdict,
      { model: "stub", answer: "an answer", confidence: "high" },
      {
        consensus: ["c"],
        contradictions: [],
        uniqueInsights: [],
        blindSpots: [],
        recommendation: "rec",
        confidence: "high",
      },
      { answer: "final", caveats: [] },
    ];
    const parse = (schema as { safeParse?: (v: unknown) => { success: boolean } } | undefined)?.safeParse;
    for (const candidate of candidates) {
      if (parse?.(candidate)?.success) {
        if (invalidPlan && candidate && typeof candidate === "object" && "steps" in candidate) return {};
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

const judged: Judgment = {
  consensus: ["c"],
  contradictions: [],
  uniqueInsights: [],
  blindSpots: [],
  recommendation: "rec",
  confidence: "high",
};

const fuseRaw = async (): Promise<FuseResult> => ({
  answer: "final",
  judgment: judged,
  panel: [],
  status: "finished",
});

const dir = `/tmp/of-cli-${process.pid}-${Math.floor(Math.random() * 1e6)}`;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("suggested commands keep the original session through the full review loop", async () => {
  const engine = new SmithersFusionsEngine({ dir, agentFor: makeStubAgentFor() });
  const run = runner(createCli({ engine, fuseRaw }));
  const session = "Rae's weekend release";
  let step = await run(["plan", "task", "--session", session, "--panel", "stub", "--judge", "stub"]);
  for (const action of ["implement", "review", "fix", "review", "result"]) {
    // Parse only the fixed fixture command as a POSIX shell would, without starting a model.
    const command = step.cta.commands[0].command;
    const parsed = Bun.spawnSync(["sh", "-c", `printf '%s\\0' ${command}`]);
    expect(parsed.exitCode).toBe(0);
    const words = parsed.stdout.toString().split("\0").slice(0, -1);
    expect(words).toEqual(["smithers-fusions", action, "--session", session]);
    step = await run(words.slice(1));
    expect(step.session).toBe(session);
  }
  expect(step.lgtm).toBe(true);
}, 30_000);

test("invalid synthesis fails the plan command and leaves an inspectable run", async () => {
  const engine = new SmithersFusionsEngine({ dir, agentFor: makeStubAgentFor({ invalidPlan: true }) });
  const run = runner(createCli({ engine, fuseRaw }));
  const session = "bad-plan";
  const result = await run(["plan", "task", "--panel", "stub", "--judge", "stub", "--session", session]);
  expect(await engine.state(session)).toMatchObject({ phase: "plan", status: "failed", needsResume: false });
  expect(result.code).toBe("FUSION_FAILED");
  expect(result.cta.commands[0].command).toBe(`smithers-fusions result --session ${session}`);
  expect((await run(["result", "--session", session])).phase).toBe("plan");
}, 60_000);

test("durable cli drives the full start→implement→review→fix→review→done loop", async () => {
  const engine = new SmithersFusionsEngine({ dir, agentFor: makeStubAgentFor() });
  const cli = createCli({ engine, fuseRaw });
  const run = runner(cli);

  const started = await run(["plan", "task", "--panel", "m/a,m/b", "--judge", "m/j"]);
  expect(started.session).toBeString();
  expect(started.phase).toBe("plan");
  expect(started.plan.steps[0].title).toBe("step one");
  expect(started.cta.commands[0].command).toBe(`smithers-fusions implement --session ${started.session}`);

  const implemented = await run(["implement", "--session", started.session]);
  expect(implemented.phase).toBe("implement");
  expect(implemented.implementation.summary).toBe("implemented");
  expect(implemented.cta.commands[0].command).toBe(`smithers-fusions review --session ${started.session}`);

  const reviewed = await run(["review", "--session", started.session]);
  expect(reviewed.phase).toBe("review");
  expect(reviewed.lgtm).toBe(false);
  expect(reviewed.cta.commands[0].command).toBe(`smithers-fusions fix --session ${started.session}`);

  const fixed = await run(["fix", "--session", started.session]);
  expect(fixed.phase).toBe("fix");
  expect(fixed.fix.summary).toBe("implemented");
  expect(fixed.cta.commands[0].command).toBe(`smithers-fusions review --session ${started.session}`);

  const approved = await run(["review", "--session", started.session]);
  expect(approved.phase).toBe("done");
  expect(approved.lgtm).toBe(true);
  expect(approved.cta.commands[0].command).toBe(`smithers-fusions result --session ${started.session}`);

  const status = await run(["status", "--session", started.session]);
  expect(status).toMatchObject({
    session: started.session,
    phase: "done",
    iteration: 1,
    lgtm: true,
    pendingGate: null,
  });

  const result = await run(["result", "--session", started.session]);
  expect(result.session).toBe(started.session);
  expect(result.phase).toBe("done");
  expect(result.output.lgtm).toBe(true);

  const fused = await run(["fuse", "q", "--panel", "stub", "--judge", "stub"]);
  expect(fused.answer).toBe("final");
  expect(fused.judgment).toEqual(judged);
  expect(fused.panel).toEqual([]);
}, 60_000);

test("durable cli reports missing sessions and wrong phases", async () => {
  const engine = new SmithersFusionsEngine({ dir: `${dir}-errors`, agentFor: makeStubAgentFor() });
  const cli = createCli({ engine, fuseRaw });
  const run = runner(cli);

  const missing = await run(["implement", "--session", "bogus"]);
  expect(missing.code).toBe("SESSION_NOT_FOUND");

  const started = await run(["plan", "task", "--session", "wrong-phase", "--panel", "stub", "--judge", "stub"]);
  const wrong = await run(["review", "--session", started.session]);
  expect(wrong.code).toBe("WRONG_PHASE");
}, 60_000);

test("an LGTM review interrupted before its acknowledgement is finished by following the fix error", async () => {
  const engine = new SmithersFusionsEngine({ dir: `${dir}-lgtm`, agentFor: makeStubAgentFor() });
  const run = runner(createCli({ engine, fuseRaw }));

  const { session } = await run(["plan", "task", "--panel", "stub", "--judge", "stub"]);
  await run(["implement", "--session", session]);
  await run(["review", "--session", session]);
  await run(["fix", "--session", session]);
  // `review` advances twice on LGTM. Stop after the first, as a killed process would.
  const reviewed = await engine.advance(session);
  expect(reviewed).toMatchObject({ phase: "review", pendingGate: "review-1-gate", lgtm: true });

  const wrong = await run(["fix", "--session", session]);
  expect(wrong.code).toBe("WRONG_PHASE");
  expect(wrong.cta.commands[0].command).toBe(`smithers-fusions review --session ${session}`);

  const done = await run(["review", "--session", session]);
  expect(done).toMatchObject({ phase: "done", lgtm: true });
}, 60_000);

test("plan can retry the same id after correcting an unknown model", async () => {
  const stub = makeStubAgentFor();
  const engine = new SmithersFusionsEngine({
    dir,
    agentFor(id) {
      if (id === "typo") throw new Error("Unknown model typo");
      return stub();
    },
  });
  const run = runner(createCli({ engine, fuseRaw }));
  const plan = (model: string) =>
    run(["plan", "task", "--session", "retry-me", "--panel", "stub", "--judge", model]);
  const failure = await plan("typo");
  expect(await plan("stub")).toMatchObject({ session: "retry-me", phase: "plan" });
  expect(failure.message).toContain("Unknown model typo");
  expect((await plan("stub")).code).toBe("RUN_EXISTS");
}, 30_000);

test("setup keeps duplicate panel slots and judge roles distinct", async () => {
  const calls: string[] = [];
  const stub = makeStubAgentFor();
  let slot = 0;
  const engine = new SmithersFusionsEngine({
    dir,
    agentFor(id, role) {
      const label = role === "panelist" ? `${id}-${slot++}` : `${id}-${role}`;
      const agent = stub();
      return {
        supportsNativeStructuredOutput: true,
        async generate(args) {
          calls.push(label);
          return agent.generate(args);
        },
      };
    },
  });
  const state = await engine.start("task", { panel: ["a", "b", "a"], judge: "b" }, "roles");
  expect(state.pendingGate).toBe("plan-gate");
  expect(calls.sort()).toEqual(["a-0", "a-2", "b-1", "b-judge", "b-synthesizer"]);
}, 30_000);
