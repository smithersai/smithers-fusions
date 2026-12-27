import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentLike } from "../../src/types";

// Bun's module replacements affect the whole process. Never install them in
// the main test runner, which also runs the real Smithers integration suites.
if (process.env.SF_RECORDING_CHILD !== "1") {
  test("offline fusion and durable render contracts", () => {
    const child = Bun.spawnSync([process.execPath, "test", import.meta.path], {
      env: { ...process.env, SF_RECORDING_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 25_000,
    });
    if (child.exitCode !== 0) throw new Error(child.stdout.toString() + child.stderr.toString());
  }, 30_000);
} else {
  type Row = Record<string, unknown>;
  type Element = { kind: string; props: Row; key?: string };
  type Render = (context: Row) => Element;
  const jsx = (kind: string, props: Row, key?: string) => ({ kind, props, key });
  const children = (element: Element) => element.props.children as Element[];
  const sequence = (tree: Element) => children(tree.props.children as Element);
  const byId = (els: Element[], id: string) => {
    const found = els.find((el) => el.props.id === id);
    if (!found) throw new Error("Missing rendered task " + id);
    return found.props;
  };

  let render: Render;
  let rows: Record<string, Row[]>;
  let status: string;
  let dir: string;
  let dbPath: string;
  let options: Row;
  let failRead: boolean;
  let failClose: boolean;
  let events: string[];
  const db = {
    close() {
      events.push("close");
      if (failClose) throw new Error("close failed");
    },
  };
  const tables = {};
  function createSmithers(schemas: Row, config: Row) {
    events.push("create");
    expect(config.dbPath).toBe(dbPath);
    return {
      db, tables,
      Workflow: "Workflow", Sequence: "Sequence", Parallel: "Parallel", Task: "Task", Approval: "Approval",
      outputs: Object.fromEntries(Object.keys(schemas).map((name) => [name, name])),
      smithers(callback: Render) {
        render = callback;
        return { db, render };
      },
    };
  }

  class UnexpectedAgent {
    constructor() { throw new Error("Unexpected model resolution"); }
  }
  mock.module("smithers-orchestrator/jsx-runtime", () => ({ jsx, jsxs: jsx }));
  mock.module("smithers-orchestrator", () => ({
    createSmithers,
    SmithersDb: class {},
    approvalDecisionSchema: z.object({ approved: z.boolean() }),
    SmithersErrorInstance: Error,
    AnthropicAgent: UnexpectedAgent, AntigravityAgent: UnexpectedAgent, ClaudeCodeAgent: UnexpectedAgent,
    CodexAgent: UnexpectedAgent, GeminiAgent: UnexpectedAgent, KimiAgent: UnexpectedAgent, OpenAIAgent: UnexpectedAgent,
    runWorkflow(workflow: Row, args: Row) {
      expect(workflow.render).toBe(render);
      events.push("run");
      options = args;
      return Effect.succeed({ status });
    },
    loadOutputs(handle: unknown, schemaTables: unknown, runId: string) {
      expect(handle).toBe(db);
      expect(schemaTables).toBe(tables);
      events.push("read " + runId);
      if (failRead) throw new Error("output unavailable");
      return rows;
    },
  }));
  if (Object.is((await import("smithers-orchestrator")).createSmithers, createSmithers) === false) {
    throw new Error("Missing offline workflow double");
  }
  const { fuse, fuseWith, DEFAULT_RETRIES, DEFAULT_TIMEOUT_MS } = await import("../../src/fusion");
  const { buildPipeline, MAX_REVIEW_ITERATIONS } = await import("../../src/pipeline");
  const { finalAnswer } = await import("../../src/schemas");
  const agent = { generate: async () => { throw new Error("Recording must never invoke a provider"); } };
  const member = (id: string) => ({ id, spec: id, agent });
  const input = () => ({
    prompt: "choose a route", panel: [member("east"), member("west")], judge: member("judge"),
    synthesizer: member("writer"), schema: finalAnswer, runId: "trial", dbPath,
  });
  const answer = { answer: "north", caveats: ["ice"] };
  const judgment = {
    consensus: ["cold"], contradictions: [{ topic: "time", positions: ["fast", "slow"] }],
    uniqueInsights: [{ model: "east", insight: "snow" }], blindSpots: ["tolls"],
    recommendation: "avoid ice", confidence: "high" as const,
  };
  const east = { nodeId: "panelist-east", model: "same", answer: "E" };
  const west = { nodeId: "panelist-west", model: "same", answer: "W" };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sf-record-"));
    dbPath = join(dir, "record.db");
    status = "finished";
    events = [];
    failRead = failClose = false;
    rows = { synthesis: [answer] };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("empty panel is rejected before creating any resources", async () => {
    await expect(fuseWith({ ...input(), panel: [] })).rejects.toThrow(/at least one/);
    expect(events).toEqual([]);
    expect(existsSync(dbPath + ".logs")).toBe(false);
  });

  test("workflow and readback share the requested run and private log directory", async () => {
    await fuseWith(input());
    expect(options).toEqual({ runId: "trial", input: {}, logDir: dbPath + ".logs" });
    expect(events).toEqual(["create", "run", "read trial", "close"]);
  });

  test("generated identifiers are unique and passed back into loadOutputs", async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 3; i++) {
      await fuseWith({ ...input(), runId: undefined });
      const id = String(options.runId);
      expect(id).toMatch(/^fusion-[0-9a-f-]{36}$/);
      expect(events.at(-2)).toBe("read " + id);
      ids.add(id);
    }
    expect(ids.size).toBe(3);
  });

  test("input order is based on node identity across column conventions, never model labels", async () => {
    rows.panelResponse = [{ node_id: west.nodeId, model: west.model, answer: "W" }, east];
    expect((await fuseWith(input())).panel).toEqual([{ model: "same", answer: "E" }, { model: "same", answer: "W" }]);
  });

  test("unmatched and missing node ids retain relative order after the known panel", async () => {
    rows.panelResponse = [{ ...east, nodeId: "other", answer: "unknown" }, west, { model: "east", answer: "anonymous" }, east];
    expect((await fuseWith(input())).panel.map((p) => p.answer)).toEqual(["E", "W", "unknown", "anonymous"]);
  });

  test("repeated responses for one member retain read order", async () => {
    rows.panelResponse = [west, { ...east, answer: "draft" }, east];
    expect((await fuseWith(input())).panel.map((p) => p.answer)).toEqual(["draft", "E", "W"]);
  });

  test("an invalid confidence discards only that panelist", async () => {
    rows.panelResponse = [{ ...east, confidence: "certain" }, west];
    expect((await fuseWith(input())).panel).toEqual([{ model: "same", answer: "W" }]);
  });

  test("SQL null confidence leaves the answer usable", async () => {
    rows.panelResponse = [{ ...east, confidence: null }];
    const { panel } = await fuseWith(input());
    expect(panel[0].answer).toBe("E");
    expect(panel[0].confidence).toBeUndefined();
  });

  test("wrapped panel content survives alongside metadata", async () => {
    rows.panelResponse = [{ nodeId: east.nodeId, answer: JSON.stringify({ model: "nested", answer: "ok" }) }];
    expect((await fuseWith(input())).panel).toEqual([{ model: "nested", answer: "ok" }]);
  });

  test("latest judgment retains camel-case fields and decoded nested positions", async () => {
    rows.judgment = [{ ...judgment, recommendation: "obsolete" }, {
      ...judgment, contradictions: JSON.stringify(judgment.contradictions), runId: "trial",
    }];
    expect((await fuseWith(input())).judgment).toEqual(judgment);
  });

  test("a broken final judgment never silently resurrects an earlier recommendation", async () => {
    rows.judgment = [judgment, { ...judgment, contradictions: [null] }];
    expect((await fuseWith(input())).judgment).toEqual({
      consensus: [], contradictions: [], uniqueInsights: [], blindSpots: [], recommendation: "", confidence: "low",
    });
  });

  test("latest synthesis preserves JSON-shaped prose byte for byte", async () => {
    const text = '{ "origin": "north", "n": 1 }';
    rows.synthesis = [answer, { answer: text, caveats: "[]", iteration: 4 }];
    expect((await fuseWith(input())).output).toEqual({ answer: text, caveats: [] });
  });

  test("a malformed last synthesis fails even when an earlier one was usable", async () => {
    rows.synthesis.push({ answer: "oops", caveats: [false] });
    await expect(fuseWith(input())).rejects.toThrow(/expected schema.*trial/);
  });

  test("missing synthesis identifies both the run and runtime outcome", async () => {
    rows = { panelResponse: [east], judgment: [judgment] };
    status = "cancelled";
    await expect(fuseWith(input())).rejects.toThrow(/trial, status: cancelled/);
    expect(events.at(-1)).toBe("close");
  });

  test("status is taken from the workflow even if partial outputs are readable", async () => {
    status = "continued";
    expect((await fuseWith(input())).status).toBe("continued");
  });

  test("strict output has no durable metadata attached", async () => {
    rows.synthesis = [{ payload: { distance: 5 }, runId: "trial", nodeId: "synthesize" }];
    const result = await fuseWith({ ...input(), schema: z.strictObject({ distance: z.number() }) });
    expect(result.output).toEqual({ distance: 5 });
  });

  test("open output preserves user-owned metadata names inside the payload", async () => {
    const payload = { answer: "yes", nodeId: "mine", iteration: 10, runId: "custom", extra: { a: 1 } };
    rows.synthesis = [{ payload, runId: "trial", iteration: 0 }];
    const result = await fuseWith({ ...input(), schema: z.looseObject({ answer: z.string() }) });
    expect(result.output).toEqual(payload);
  });

  test("flat schemas with a field literally named payload are not unpacked", async () => {
    rows.synthesis = [{ payload: "yes", runId: "trial" }];
    const result = await fuseWith({ ...input(), schema: z.object({ payload: z.string() }) });
    expect(result.output).toEqual({ payload: "yes" });
  });

  test("read failure closes the handle and removes the database family and logs", async () => {
    const files = ["", "-wal", "-shm"].map((suffix) => dbPath + suffix);
    for (const file of files) writeFileSync(file, "ours");
    failRead = true;
    await expect(fuseWith(input())).rejects.toThrow("output unavailable");
    expect(events.at(-1)).toBe("close");
    for (const file of [...files, dbPath + ".logs"]) expect(existsSync(file)).toBe(false);
  });

  test("retention suppresses unlinking but still closes the writer", async () => {
    writeFileSync(dbPath, "ours");
    await fuseWith({ ...input(), cleanup: false });
    expect(events.at(-1)).toBe("close");
    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(dbPath + ".logs")).toBe(true);
  });

  test("best-effort close cannot mask the read error", async () => {
    failRead = failClose = true;
    await expect(fuseWith(input())).rejects.toThrow("output unavailable");
    expect(existsSync(dbPath + ".logs")).toBe(false);
  });

  test("simple fuse projects the public result without internal caveats or row metadata", async () => {
    rows.judgment = [judgment];
    rows.panelResponse = [west, east];
    expect(await fuse(input())).toEqual({
      answer: "north", status: "finished", judgment,
      panel: [{ model: "same", answer: "E" }, { model: "same", answer: "W" }],
    });
  });

  test("simple fuse reports a missing panel without exposing internal synthesis data", async () => {
    rows.judgment = [judgment];
    expect(await fuse(input())).toEqual({
      answer: "north", status: "finished", judgment, panel: [],
      warnings: ["Panel returned 0 valid responses for 2 slots. Missing or invalid responses were omitted."],
    });
  });

  test("a malformed panel response leaves the valid answer and a public warning", async () => {
    rows.panelResponse = [{ ...east, confidence: "certain" }, west];
    rows.judgment = [judgment];
    expect(await fuse(input())).toEqual({
      answer: "north", status: "finished", judgment,
      panel: [{ model: "same", answer: "W" }],
      warnings: [expect.stringMatching(/^Panel returned 1 valid responses? for 2 slots\. Missing or invalid responses were omitted\.$/)],
    });
  });

  test("every permutation of three completions returns the configured panel order", async () => {
    const entries = [east, west, { ...east, nodeId: "panelist-south", answer: "S" }];
    const panel = [...input().panel, member("south")];
    for (const first of entries) {
      for (const second of entries.filter((row) => row !== first)) {
        rows.panelResponse = [first, second, ...entries.filter((row) => row !== first && row !== second)];
        const result = await fuseWith({ ...input(), panel });
        expect(result.panel.map((row) => row.answer)).toEqual(["E", "W", "S"]);
      }
    }
  });

  test("panel fan-out gives each member an independent failure boundary", async () => {
    await fuseWith(input());
    const [parallel] = sequence(render({ outputs: {} }));
    expect(parallel.props.maxConcurrency).toBe(2);
    expect(children(parallel).map((el) => [el.key, el.props.id, el.props.continueOnFail])).toEqual([
      ["east", "panelist-east", true], ["west", "panelist-west", true],
    ]);
  });

  test("default reliability bounds apply to every stage", async () => {
    await fuseWith(input());
    const [panel, judge, synth] = sequence(render({ outputs: {} }));
    for (const task of [...children(panel), judge, synth]) {
      expect(task.props).toMatchObject({ retries: DEFAULT_RETRIES, timeoutMs: DEFAULT_TIMEOUT_MS });
    }
  });

  test("zero retries and a caller deadline survive task construction", async () => {
    await fuseWith({ ...input(), retries: 0, timeoutMs: 812 });
    const [panel, judge, synth] = sequence(render({ outputs: {} }));
    for (const task of [...children(panel), judge, synth]) {
      expect(task.props).toMatchObject({ retries: 0, timeoutMs: 812 });
    }
  });

  test("synthesis sees the most recent recommendation and all available panel voices", async () => {
    await fuseWith(input());
    const outputs = { panelResponse: [west, east], judgment: [{ ...judgment, recommendation: "stale" }, judgment] };
    const prompt = byId(sequence(render({ outputs })), "synthesize").children;
    expect(prompt).toContain("avoid ice");
    expect(prompt).not.toContain("stale");
    expect(prompt).toContain("Answer: W");
    expect(prompt).toContain("Answer: E");
  });

  test("a custom schema replaces the built-in answer instructions", async () => {
    rows.synthesis = [{ route: "north", cost: 5 }];
    await fuseWith({ ...input(), schema: z.object({ route: z.string(), cost: z.number() }) });
    const prompt = byId(sequence(render({ outputs: {} })), "synthesize").children;
    expect(prompt).toContain('["route","cost"]');
    expect(prompt).not.toContain("caveats");
  });

  test("native structured results are packed after the agent receives the original strict schema", async () => {
    const schema = z.strictObject({ runId: z.string() });
    const payload = { runId: "user" };
    rows.synthesis = [{ payload }];
    let request: unknown;
    const native = {
      supportsNativeStructuredOutput: true,
      async generate(args?: unknown) {
        request = args;
        return { _output: payload, usage: 4 };
      },
    };
    await fuseWith({ ...input(), schema, synthesizer: { ...member("writer"), agent: native } });
    const task = byId(sequence(render({ outputs: {} })), "synthesize");
    const result = await (task.agent as AgentLike).generate({ outputSchema: task.outputSchema, prompt: "sample" });
    expect((request as Row).outputSchema).toBe(schema);
    expect((request as Row).prompt).toBe("sample");
    expect(result).toEqual({ _output: { payload }, usage: 4 });
  });

  test("text extraction packs validated open objects without stripping extension keys", async () => {
    const payload = { answer: "yes", more: 1 };
    rows.synthesis = [{ payload }];
    await fuseWith({ ...input(), schema: z.looseObject({ answer: z.string() }) });
    const task = byId(sequence(render({ outputs: {} })), "synthesize");
    const schema = task.outputSchema as z.ZodType;
    expect(schema.parse(payload)).toEqual({ payload });
    expect(schema.safeParse({ more: 1 }).success).toBe(false);
  });

  const approved = { approved: true };
  const plan = { steps: [{ title: "design", detail: "map" }], risks: [], files: [] };
  const impl = { summary: "initial build", changes: [] };
  const ready = { "plan-synth": plan, "plan-gate": approved, "impl-synth": impl, "impl-gate": approved };
  const issues = { summary: "revise", issues: [{ severity: "high", description: "first flaw" }], lgtm: false };
  function pipeline(saved: Row = {}, overrides: Row = {}) {
    const roles: string[] = [];
    buildPipeline(dbPath, {
      agentFor(id, role) { roles.push(role + ":" + id); return agent; },
      retries: 0, timeoutMs: 173,
    });
    const elements = sequence(render({
      input: { panel: ["one", "two"], judge: "ref", task: "build", ...overrides },
      outputMaybe: (_key: unknown, opts: { nodeId: string }) => saved[opts.nodeId],
    }));
    return { elements, roles, ids: elements.map((el) => el.key) };
  }

  test("default synthesizer inherits the judge identity but has a separate role", () => {
    expect(pipeline().roles).toEqual(["panelist:one", "panelist:two", "judge:ref", "synthesizer:ref"]);
  });

  test("explicit writer identity is preserved on resumed phases", () => {
    expect(pipeline(ready, { synthesizer: "editor" }).roles.filter((role) => role.startsWith("synthesizer:")))
      .toEqual(["synthesizer:editor", "synthesizer:editor", "synthesizer:editor"]);
  });

  test("duplicate labels still produce distinct stable task ids", () => {
    const { elements } = pipeline({}, { panel: ["same", "same"] });
    expect(children(elements[0]).map((el) => el.props.id)).toEqual(["plan-p-0", "plan-p-1"]);
  });

  test("phase-specific retries and deadlines reach the resumed review", () => {
    const { elements } = pipeline(ready);
    const panel = elements.find((el) => el.key === "review-0-panel")!;
    for (const task of [...children(panel).map((el) => el.props), byId(elements, "review-0-judge"), byId(elements, "review-0-synth")]) {
      expect(task).toMatchObject({ retries: 0, timeoutMs: 173, continueOnFail: true });
    }
  });

  test("orphan approval cannot render an implementation without plan content", () => {
    expect(pipeline({ "plan-gate": approved }).ids).toEqual(["plan-panel", "plan-judge", "plan-synth"]);
  });

  test("the first plan step labels the approval request", () => {
    const { elements } = pipeline({ "plan-synth": plan });
    expect(byId(elements, "plan-gate")).toMatchObject({ request: { summary: "design" }, output: "gate", onDeny: "continue" });
  });

  test("the implementation gate blocks review when denied", () => {
    const { ids } = pipeline({ ...ready, "impl-gate": { approved: false } });
    expect(ids.at(-1)).toBe("impl-gate");
  });

  test("only schema-valid responses from the current phase enter its judge prompt", () => {
    const { elements } = pipeline({
      ...ready, "plan-p-0": { ...east, answer: "old phase" },
      "review-0-p-0": { answer: "invalid row" }, "review-0-p-1": JSON.stringify(west),
    });
    const prompt = byId(elements, "review-0-judge").children;
    expect(prompt).toContain("1. Model: same\nAnswer: W");
    expect(prompt).not.toContain("invalid row");
    expect(prompt).not.toContain("old phase");
  });

  test("malformed judge content falls back without losing valid panel evidence", () => {
    const { elements } = pipeline({ "plan-judge": { recommendation: "unverified" }, "plan-p-0": east });
    const prompt = byId(elements, "plan-synth").children;
    expect(prompt).toContain('"confidence": "low"');
    expect(prompt).toContain("Answer: E");
    expect(prompt).not.toContain("unverified");
  });

  test("review gate advertises issues and waits for approval before generating a fix", () => {
    const { elements, ids } = pipeline({ ...ready, "review-0-synth": issues });
    expect(ids.at(-1)).toBe("review-0-gate");
    expect(byId(elements, "review-0-gate").request).toMatchObject({ summary: "revise", title: expect.stringContaining("issues") });
  });

  test("an acknowledged LGTM ends the rendered sequence despite stale later rows", () => {
    const { ids } = pipeline({
      ...ready, "review-0-synth": { ...issues, lgtm: true, issues: [] }, "review-0-gate": approved,
      "fix-0-synth": impl, "fix-0-gate": approved,
    });
    expect(ids.at(-1)).toBe("review-0-gate");
  });

  test("each fix sees cumulative changes and only the latest issues", () => {
    const { elements } = pipeline({
      ...ready, "review-0-synth": issues, "review-0-gate": approved,
      "fix-0-synth": { summary: "prior fix", changes: [{ file: "file.ts", description: "patch detail" }] },
      "fix-0-gate": approved, "review-1-synth": { ...issues, issues: [{ severity: "low", description: "second flaw" }] },
      "review-1-gate": approved,
    });
    const prompt = byId(elements, "fix-1-judge").children;
    for (const text of ["initial build", "prior fix", "patch detail", "second flaw"]) expect(prompt).toContain(text);
    expect(prompt).not.toContain("first flaw");
  });

  test("synthesis tasks write to their phase schema rather than a shared answer table", () => {
    const { elements } = pipeline({ ...ready, "review-0-synth": issues, "review-0-gate": approved });
    expect(elements.filter((el) => el.key?.endsWith("-synth")).map((el) => el.props.output))
      .toEqual(["plan", "implementation", "reviewVerdict", "fix"]);
  });

  test("each approved fix extends the render by exactly one round up to the budget", () => {
    const saved: Row = { ...ready };
    for (let i = 0; i <= MAX_REVIEW_ITERATIONS; i++) {
      const { ids } = pipeline(saved);
      expect(ids.at(-1)).toBe(i === MAX_REVIEW_ITERATIONS ? "fix-" + (i - 1) + "-gate" : "review-" + i + "-synth");
      expect(new Set(ids).size).toBe(ids.length);
      saved["review-" + i + "-synth"] = issues;
      saved["review-" + i + "-gate"] = approved;
      saved["fix-" + i + "-synth"] = impl;
      saved["fix-" + i + "-gate"] = approved;
    }
  });
}
