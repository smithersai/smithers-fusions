import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SmithersFusionsEngine, type EngineState } from "../../src/engine";
import type { PhaseRole } from "../../src/pipeline";
import type { AgentLike } from "../../src/types";

// The other durable tests use stubs that ignore who is being called and what the
// prompt says, so they prove the phases advance but not that a phase was given
// the right material. Here every agent records its (model, role, prompt) and
// answers with a marker unique to the step, model and role. Each engine call runs
// at most one fusion, so the calls recorded during it belong to that step.

type Call = { model: string; role: PhaseRole; prompt: string };
type Synth = Record<string, unknown>;
type Faults = { panel?: string; judge?: boolean };

const root = mkdtempSync(join(tmpdir(), "sf-dataflow-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TASK = "TASK-MARKER add rate limiting";
const CONFIG = { panel: ["panel/a", "panel/b"], judge: "judge/j", synthesizer: "synth/s" };

const planOf = (step: string): Synth => ({
  steps: [{ title: `${step}-title`, detail: `${step}-detail` }],
  risks: [`${step}-risk`],
  files: [`${step}.ts`],
});
const changeOf = (step: string): Synth => ({
  summary: `${step}-summary`,
  changes: [{ file: `${step}.ts`, description: `${step}-change` }],
});
const verdictOf = (step: string, lgtm: boolean): Synth => ({
  lgtm,
  summary: `${step}-verdict`,
  issues: lgtm ? [] : [{ severity: "high", file: `${step}.ts`, description: `${step}-issue` }],
});

const answerOf = (step: string, model: string): string => `<answer ${step} ${model}>`;
const judgedOf = (step: string) => ({
  consensus: [`<consensus ${step}>`],
  contradictions: [{ topic: `<topic ${step}>`, positions: ["x", "y"] }],
  uniqueInsights: [{ model: "panel/a", insight: `<insight ${step}>` }],
  blindSpots: [`<blindspot ${step}>`],
  recommendation: `<recommendation ${step}>`,
  confidence: "high",
});

function promptText(args: unknown): string {
  const prompt = (args as { prompt?: unknown } | undefined)?.prompt;
  if (typeof prompt !== "string") throw new Error("smithers did not pass a string prompt to the agent");
  return prompt;
}

/** Drives one run; every step uses a fresh engine and fresh agents, like a new CLI process. */
function driver(runId: string) {
  const dir = join(root, runId);
  const during = async (
    step: string,
    synth: Synth | undefined,
    faults: Faults,
    act: (engine: SmithersFusionsEngine) => Promise<EngineState>,
  ): Promise<{ state: EngineState; calls: Call[] }> => {
    const calls: Call[] = [];
    const agentFor = (model: string, role: PhaseRole): AgentLike =>
      ({
        supportsNativeStructuredOutput: true,
        async generate(args?: unknown) {
          calls.push({ model, role, prompt: promptText(args) });
          if (role === "panelist") {
            if (faults.panel === model) return { output: { malformed: answerOf(step, model) } };
            // No `confidence`: it is optional, and is persisted as SQL NULL.
            return { output: { model, answer: answerOf(step, model) } };
          }
          if (role === "judge") return { output: faults.judge ? { malformed: true } : judgedOf(step) };
          if (!synth) throw new Error(`no fusion should run during ${step}`);
          return { output: synth };
        },
      }) as AgentLike;
    const state = await act(new SmithersFusionsEngine({ dir, agentFor }));
    return { state, calls };
  };
  return {
    start: (synth: Synth, faults: Faults = {}, config = CONFIG as { panel: string[]; judge: string; synthesizer?: string }) =>
      during("plan", synth, faults, (engine) => engine.start(TASK, config, runId)),
    advance: (step: string, synth: Synth, faults: Faults = {}) =>
      during(step, synth, faults, (engine) => engine.advance(runId)),
    idle: (step: string, act: (engine: SmithersFusionsEngine) => Promise<EngineState>) =>
      during(step, undefined, {}, act),
  };
}

const roster = (calls: Call[]): string[] => calls.map((c) => `${c.role}=${c.model}`).sort();
const FULL_ROSTER = ["judge=judge/j", "panelist=panel/a", "panelist=panel/b", "synthesizer=synth/s"];

function promptOf(calls: Call[], role: PhaseRole): string {
  const found = calls.find((c) => c.role === role);
  if (!found) throw new Error(`no ${role} call recorded`);
  return found.prompt;
}

/** Every step marker (`<answer …>`, `<insight …>`, …) quoted in a prompt. */
const markers = (prompt: string): string[] => [...new Set(prompt.match(/<[a-z]+ [^>]+>/g) ?? [])].sort();

/** panel → judge → synthesizer, each handed this step's material and nothing from another step. */
function expectFusion(step: string, calls: Call[], context: string[], absent: string[] = []): void {
  // Exactly one call per member: nothing is re-billed on resume and no role is misrouted.
  expect(roster(calls)).toEqual(FULL_ROSTER);

  const answers = CONFIG.panel.map((model) => answerOf(step, model));
  for (const call of calls) {
    for (const text of [TASK, ...context]) expect(call.prompt).toContain(text);
    for (const text of absent) expect(call.prompt).not.toContain(text);
  }
  for (const call of calls.filter((c) => c.role === "panelist")) expect(markers(call.prompt)).toEqual([]);
  expect(markers(promptOf(calls, "judge"))).toEqual(answers);
  expect(markers(promptOf(calls, "synthesizer"))).toEqual(
    [
      ...answers,
      `<consensus ${step}>`,
      `<topic ${step}>`,
      `<insight ${step}>`,
      `<blindspot ${step}>`,
      `<recommendation ${step}>`,
    ].sort(),
  );
}

const PLAN = ["plan-title", "plan-detail", "plan-risk", "plan.ts"];
const changed = (step: string): string[] => [`${step}-summary`, `${step}.ts: ${step}-change`];

describe("durable pipeline dataflow", () => {
  test("each phase's fusion receives the approved work so far, across fresh engines", async () => {
    const run = driver("full-loop");

    const plan = await run.start(planOf("plan"));
    expect(plan.state).toMatchObject({ pendingGate: "plan-gate", output: planOf("plan") });
    expectFusion("plan", plan.calls, []);

    const impl = await run.advance("impl", changeOf("impl"));
    expect(impl.state).toMatchObject({ pendingGate: "impl-gate", output: changeOf("impl") });
    expectFusion("impl", impl.calls, PLAN);

    const review0 = await run.advance("review0", verdictOf("review0", false));
    expect(review0.state).toMatchObject({ pendingGate: "review-0-gate", lgtm: false });
    expectFusion("review0", review0.calls, [...PLAN, ...changed("impl")]);

    const fix0 = await run.advance("fix0", changeOf("fix0"));
    expect(fix0.state).toMatchObject({ pendingGate: "fix-0-gate", output: changeOf("fix0") });
    expectFusion("fix0", fix0.calls, [...PLAN, ...changed("impl"), "review0-issue"]);

    // The second review judges implementation + fix, not the fix on its own.
    const review1 = await run.advance("review1", verdictOf("review1", false));
    expect(review1.state).toMatchObject({ pendingGate: "review-1-gate", lgtm: false, iteration: 1 });
    expectFusion("review1", review1.calls, [...PLAN, ...changed("impl"), ...changed("fix0")]);

    // The second fix works on the newest issues, not the ones already fixed.
    const fix1 = await run.advance("fix1", changeOf("fix1"));
    expect(fix1.state).toMatchObject({ pendingGate: "fix-1-gate", output: changeOf("fix1") });
    expectFusion("fix1", fix1.calls, [...PLAN, ...changed("impl"), ...changed("fix0"), "review1-issue"], ["review0-issue"]);

    const review2 = await run.advance("review2", verdictOf("review2", true));
    expect(review2.state).toMatchObject({ pendingGate: "review-2-gate", lgtm: true, iteration: 2 });
    expectFusion("review2", review2.calls, [...PLAN, ...changed("impl"), ...changed("fix0"), ...changed("fix1")]);

    // Acknowledging LGTM finishes the run without calling another model.
    const done = await run.idle("acknowledge", (engine) => engine.advance("full-loop"));
    expect(done.state).toMatchObject({ phase: "done", status: "finished", output: verdictOf("review2", true) });
    expect(done.calls).toEqual([]);
  }, 90_000);

  test("without a synthesizer in the run config, the judge model synthesizes every phase", async () => {
    const run = driver("default-synth");
    const expected = ["judge=judge/j", "panelist=panel/a", "synthesizer=judge/j"];
    const plan = await run.start(planOf("plan"), {}, { panel: ["panel/a"], judge: "judge/j" });
    expect(roster(plan.calls)).toEqual(expected);
    const impl = await run.advance("impl", changeOf("impl"));
    expect(roster(impl.calls)).toEqual(expected);
  }, 60_000);

  test("a malformed panelist and a malformed judge degrade the phase without sinking it", async () => {
    const run = driver("degraded");

    const plan = await run.start(planOf("plan"), { panel: "panel/a" });
    expect(plan.state).toMatchObject({ pendingGate: "plan-gate", output: planOf("plan") });
    // The survivor still reaches the judge; the malformed row does not.
    expect(markers(promptOf(plan.calls, "judge"))).toEqual([answerOf("plan", "panel/b")]);

    const impl = await run.advance("impl", changeOf("impl"), { judge: true });
    expect(impl.state).toMatchObject({ pendingGate: "impl-gate", output: changeOf("impl") });
    // No judgment for this phase: the synthesizer gets the answers, never the plan's judgment.
    expect(markers(promptOf(impl.calls, "synthesizer"))).toEqual(CONFIG.panel.map((m) => answerOf("impl", m)));
  }, 60_000);

  test.each(["plan-gate", "impl-gate", "review-0-gate", "fix-0-gate"])(
    "denying %s stops the run and never calls another model",
    async (gate) => {
      const run = driver(`deny-${gate}`);
      let last = await run.start(planOf("plan"));
      const steps: [string, Synth][] = [
        ["impl", changeOf("impl")],
        ["review0", verdictOf("review0", false)],
        ["fix0", changeOf("fix0")],
      ];
      for (const [step, synth] of steps) {
        if (last.state.pendingGate === gate) break;
        last = await run.advance(step, synth);
      }
      expect(last.state.pendingGate).toBe(gate);

      const denied = await run.idle("deny", (engine) => engine.advance(`deny-${gate}`, "deny", "not this"));
      expect(denied.state).toMatchObject({ phase: "stopped", pendingGate: null, needsResume: false });
      // The rejected work stays readable through `result`.
      expect(denied.state.output).toEqual(last.state.output);
      expect(denied.calls).toEqual([]);

      // A later approve or resume from a new process must not revive it.
      for (const again of [
        await run.idle("approve", (engine) => engine.advance(`deny-${gate}`)),
        await run.idle("resume", (engine) => engine.resume(`deny-${gate}`)),
      ]) {
        expect(again.state.phase).toBe("stopped");
        expect(again.calls).toEqual([]);
      }
    },
    60_000,
  );
});

type Reply = (call: Call) => unknown;

/** Well-formed output for every role, regardless of what the prompt asks for. */
const scripted = (step: string, synth: Synth): Reply => ({ model, role }) => {
  if (role === "panelist") return { model, answer: answerOf(step, model) };
  if (role === "judge") return judgedOf(step);
  return synth;
};

/** Returns the shape named by the prompt's last "Return ..." instruction. */
function literalReply(step: string, { model, prompt }: Call): unknown {
  const directive = prompt.slice(prompt.lastIndexOf("Return "));
  const names = (...fields: string[]) =>
    fields.every((field) => new RegExp(`\\b${field}\\b`).test(directive));

  if (names("consensus", "blindSpots")) return judgedOf(step);
  if (names("lgtm", "issues")) return verdictOf(step, true);
  if (names("steps", "risks", "files")) return planOf(step);
  if (names("summary", "changes")) return changeOf(step);
  if (names("answer", "caveats")) return { answer: "plain prose", caveats: [] };
  if (names("model", "answer")) return { model, answer: answerOf(step, model) };
  throw new Error(`prompt names no known output shape: ${directive}`);
}

/** Runs one engine step with fresh agents and a caller-supplied reply. */
async function runStep(
  dir: string,
  reply: Reply,
  act: (engine: SmithersFusionsEngine) => Promise<EngineState>,
): Promise<{ state: EngineState; calls: Call[] }> {
  const calls: Call[] = [];
  const agentFor = (model: string, role: PhaseRole) =>
    ({
      supportsNativeStructuredOutput: true,
      async generate(args?: unknown) {
        const call = { model, role, prompt: promptText(args) };
        calls.push(call);
        return { output: reply(call) };
      },
    });
  const state = await act(new SmithersFusionsEngine({ dir, agentFor }));
  return { state, calls };
}

describe("durable pipeline prompt contracts", () => {
  test("each phase synthesizer is asked for its own schema, not a final answer", async () => {
    const run = driver("synth-contracts");
    const phases = [
      { fields: ["steps", "risks", "files"], result: await run.start(planOf("plan")) },
      { fields: ["summary", "changes"], result: await run.advance("impl", changeOf("impl")) },
      {
        fields: ["lgtm", "summary", "issues"],
        result: await run.advance("review0", verdictOf("review0", false)),
      },
      { fields: ["summary", "changes"], result: await run.advance("fix0", changeOf("fix0")) },
    ];

    for (const { fields, result } of phases) {
      const prompt = promptOf(result.calls, "synthesizer");
      for (const field of fields) expect(prompt).toContain(field);
      expect(prompt).not.toMatch(/\bcaveats\b/);
    }
  }, 60_000);

  test("a synthesizer that follows its prompt literally completes every phase", async () => {
    const id = "literal-synth";
    const dir = join(root, id);
    const reply = (step: string): Reply => (call) =>
      call.role === "synthesizer" ? literalReply(step, call) : scripted(step, {})(call);

    const plan = await runStep(dir, reply("plan"), (e) => e.start(TASK, CONFIG, id));
    expect(plan.state).toMatchObject({ pendingGate: "plan-gate", output: planOf("plan") });

    const impl = await runStep(dir, reply("impl"), (e) => e.advance(id));
    expect(impl.state).toMatchObject({ pendingGate: "impl-gate", output: changeOf("impl") });

    const review = await runStep(dir, reply("review0"), (e) => e.advance(id));
    expect(review.state).toMatchObject({ pendingGate: "review-0-gate", lgtm: true });
  }, 60_000);

  test("panelists that follow their prompt literally still reach the judge", async () => {
    const id = "literal-panel";
    const reply: Reply = (call) =>
      call.role === "panelist"
        ? literalReply("plan", call)
        : scripted("plan", planOf("plan"))(call);

    const plan = await runStep(join(root, id), reply, (e) => e.start(TASK, CONFIG, id));

    expect(markers(promptOf(plan.calls, "judge"))).toEqual(
      CONFIG.panel.map((model) => answerOf("plan", model)),
    );
  }, 60_000);

  test("a transient synthesizer failure retries only the synthesizer", async () => {
    const id = "transient-synth";
    const dir = join(root, id);
    let failed = false;
    const flaky: Reply = (call) => {
      if (call.role === "synthesizer" && !failed) {
        failed = true;
        throw new Error("transient failure");
      }
      return scripted("plan", planOf("plan"))(call);
    };

    const plan = await runStep(dir, flaky, (e) => e.start(TASK, CONFIG, id));
    expect(plan.state).toMatchObject({ pendingGate: "plan-gate", output: planOf("plan") });
    expect(roster(plan.calls)).toEqual([...FULL_ROSTER, "synthesizer=synth/s"]);

    const attempts = plan.calls.filter((call) => call.role === "synthesizer");
    expect(markers(attempts[1]!.prompt)).toEqual(markers(attempts[0]!.prompt));

    // The next process runs only the implementation fusion.
    const impl = await runStep(dir, scripted("impl", changeOf("impl")), (e) => e.advance(id));
    expectFusion("impl", impl.calls, PLAN);
  }, 60_000);

  test("interleaved runs in one directory never exchange phase material", async () => {
    const dir = join(root, "shared-dir");
    const names = ["alpha", "beta"];

    for (const name of names) {
      const step = `${name}plan`;
      const plan = await runStep(dir, scripted(step, planOf(step)), (e) =>
        e.start(TASK, CONFIG, `shared-${name}`),
      );
      expect(plan.state).toMatchObject({ pendingGate: "plan-gate", output: planOf(step) });
    }

    for (const name of names) {
      const other = name === "alpha" ? "beta" : "alpha";
      const step = `${name}impl`;
      const impl = await runStep(dir, scripted(step, changeOf(step)), (e) =>
        e.advance(`shared-${name}`),
      );
      expect(impl.state).toMatchObject({ pendingGate: "impl-gate", output: changeOf(step) });
      expectFusion(step, impl.calls, [`${name}plan-title`], [`${other}plan`, `${other}impl`]);
    }
  }, 60_000);

  test("quotes, newlines, Unicode, and JSON-looking text survive persistence", async () => {
    const run = driver("awkward-text");
    const detail = 'first line\n"quoted" \\ path 日本語';
    const summary = '{ "a": 1 }';
    const description = 'keep "both"\nlines';

    await run.start({ ...planOf("plan"), steps: [{ title: "[1, 2]", detail }] });

    const output = { summary, changes: [{ file: "src/ü.ts", description }] };
    const impl = await run.advance("impl", output);
    expect(promptOf(impl.calls, "panelist")).toContain(JSON.stringify(detail));
    expect(impl.state.output).toMatchObject(output);

    const review = await run.advance("review0", verdictOf("review0", true));
    for (const call of review.calls) {
      expect(call.prompt).toContain(`${summary}\n- src/ü.ts: ${description}`);
    }
  }, 60_000);
});
