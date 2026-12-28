import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { fuse, fuseWith } from "../../src/fusion";
import { plan } from "../../src/schemas";
import type { AgentLike, PanelMember } from "../../src/types";
import { useWorkflowTimeout } from "../setup";

useWorkflowTimeout();

function stub(output: unknown): AgentLike & { supportsNativeStructuredOutput: true } {
  return {
    supportsNativeStructuredOutput: true,
    async generate() {
      return { output };
    },
  };
}

function member(id: string, output: unknown): PanelMember {
  return {
    id,
    spec: id,
    agent: stub(output),
  };
}

describe("fuseWith", () => {
  test("runs a fusion with a custom synthesis schema", async () => {
    const panel = [
      member("model-a", { model: "model-a", answer: "A", confidence: "high" }),
      member("model-b", { model: "model-b", answer: "B", confidence: "medium" }),
    ];
    const judge = member("judge", {
      consensus: ["Both models agree"],
      contradictions: [],
      uniqueInsights: [],
      blindSpots: [],
      recommendation: "Use the plan",
      confidence: "high",
    });
    const synthesizer = member("synthesizer", {
      steps: [{ title: "Add session store", detail: "Persist sessions as JSON" }],
      risks: [],
      files: ["src/session.ts"],
    });

    const result = await fuseWith({
      prompt: "Plan a change",
      panel,
      judge,
      synthesizer,
      schema: plan,
      cleanup: true,
    });

    expect(result.status).toBe("finished");
    expect(result.output.steps).toBeArray();
  });
});

const releaseSchema = z.object({
  releaseCode: z.string(),
  rollbackPlan: z.array(z.string()),
});
const releaseOutput = { releaseCode: "R-42", rollbackPlan: ["restore snapshot"] };
const planOutput = {
  steps: [{ title: "Add store", detail: "Persist sessions" }],
  risks: ["migration"],
  files: ["src/session.ts"],
};
const judged = {
  consensus: ["ship it"],
  contradictions: [],
  uniqueInsights: [{ model: "model-a", insight: "watch latency" }],
  blindSpots: ["rollback timing"],
  recommendation: "ship behind a flag",
  confidence: "high" as const,
};
const panelOf = () => [member("model-a", { model: "model-a", answer: "A" })];

/** A panel member that records prompts and computes its reply from them. */
function recording(
  id: string,
  prompts: string[],
  reply: (prompt: string) => unknown,
): PanelMember {
  const agent = {
    supportsNativeStructuredOutput: true,
    async generate(args?: unknown) {
      const prompt = (args as { prompt?: unknown } | undefined)?.prompt;
      if (typeof prompt !== "string") throw new Error("expected a string prompt");
      prompts.push(prompt);
      return { output: await reply(prompt) };
    },
  };
  return { id, spec: id, agent };
}

describe("custom fusion prompt contracts", () => {
  test("the synthesizer prompt names the requested schema's fields", async () => {
    const prompts: string[] = [];
    const result = await fuseWith({
      prompt: "Decide how to ship",
      panel: panelOf(),
      judge: member("judge", judged),
      synthesizer: recording("synth", prompts, () => releaseOutput),
      schema: releaseSchema,
    });

    expect(result.output).toEqual(releaseOutput);
    expect(prompts).toHaveLength(1);
    for (const field of Object.keys(releaseSchema.shape)) {
      expect(prompts[0]).toContain(field);
    }
    expect(prompts[0]).not.toMatch(/\bcaveats\b/);
  }, 30_000);

  test("one literal synthesizer agent serves two schemas in succession", async () => {
    const prompts: string[] = [];
    const synthesizer = recording("synth", prompts, (prompt) => {
      if (/\bcaveats\b/.test(prompt)) return { answer: "plain prose", caveats: [] };
      if (/\brollbackPlan\b/.test(prompt)) return releaseOutput;
      if (/\bsteps\b/.test(prompt)) return planOutput;
      throw new Error("prompt names no known output shape");
    });
    const shared = {
      prompt: "Decide what happens next",
      panel: panelOf(),
      judge: member("judge", judged),
      synthesizer,
    };

    const release = await fuseWith({ ...shared, schema: releaseSchema });
    const planned = await fuseWith({ ...shared, schema: plan });

    expect(release.output).toEqual(releaseOutput);
    expect(planned.output).toEqual(planOutput);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain("rollbackPlan");
  }, 30_000);

  test("default fusion still requests and preserves answer and caveats", async () => {
    const prompts: string[] = [];
    const answer = '{ "a": 1 }';
    const result = await fuse({
      prompt: "Give me the literal",
      panel: panelOf(),
      judge: member("judge", judged),
      synthesizer: recording("synth", prompts, () => ({ answer, caveats: ["example"] })),
    });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/\banswer\b/);
    expect(prompts[0]).toMatch(/\bcaveats\b/);
    expect(result.answer).toBe(answer);
    expect(result.judgment).toEqual(judged);
  }, 30_000);

  test("a one-field schema with an answer does not acquire default caveats", async () => {
    const prompts: string[] = [];
    const result = await fuseWith({
      prompt: "Give a short answer",
      panel: panelOf(),
      judge: member("judge", judged),
      synthesizer: recording("synth", prompts, () => ({ answer: "yes" })),
      schema: z.object({ answer: z.string() }),
    });
    expect(result.output).toEqual({ answer: "yes" });
    expect(prompts[0]).toContain("answer");
    expect(prompts[0]).not.toMatch(/\bcaveats\b/);
  }, 30_000);
});

describe("persisted custom synthesis", () => {
  const run = <T extends z.ZodObject>(schema: T, output: unknown) => fuseWith({
    prompt: "Choose the release",
    panel: panelOf(),
    judge: member("judge", judged),
    synthesizer: member("synth", output),
    schema,
    retries: 0,
  });

  test("a strict schema accepts its original payload without storage columns", async () => {
    const schema = z.strictObject({ title: z.string(), note: z.string().optional() });
    expect((await run(schema, { title: "T" })).output).toStrictEqual({ title: "T" });
  }, 30_000);

  test("a transformed field survives persistence as its parsed value", async () => {
    const schema = z.object({ count: z.string().transform(Number) });
    const result = await run(schema, { count: "007" });
    expect(result.status).toBe("finished");
    expect(result.output).toStrictEqual({ count: 7 });
  }, 30_000);

  test("a strict synthesis applies field transforms once and still rejects invalid input", async () => {
    const schema = z.strictObject({ title: z.string().min(1).transform((title) => `Title: ${title}`) });
    expect((await run(schema, { title: "T" })).output).toStrictEqual({ title: "Title: T" });
    await expect(run(schema, { title: "" })).rejects.toThrow(/no synthesized output/);
    await expect(run(schema, { title: "T", other: 1 })).rejects.toThrow(/no synthesized output/);
  }, 30_000);

  test("a stored field must still pass the caller's transform on read", async () => {
    const title = z.string().transform((value, ctx) => {
      ctx.addIssue({ code: "custom", message: "rejected on read" });
      return value;
    });
    for (const schema of [z.object({ title }), z.strictObject({ title })]) {
      await expect(run(schema, { title: "T" })).rejects.toThrow(/did not match the expected schema/);
    }
  }, 30_000);

  test("a loose schema returns no workflow metadata", async () => {
    const schema = z.looseObject({ title: z.string() });
    expect((await run(schema, { title: "T" })).output).toStrictEqual({ title: "T" });
  }, 30_000);

  test("an optional nested object survives the agent and database round trip", async () => {
    const schema = z.object({
      summary: z.string().optional(),
      details: z.object({ path: z.string() }).optional(),
    });
    const value = { details: { path: "src/main.ts" } };
    expect((await run(schema, value)).output).toStrictEqual(value);
  }, 30_000);

  test("a loose schema preserves additional fields supplied by the agent", async () => {
    const value = { title: "T", extra: { n: 1 } };
    expect((await run(z.looseObject({ title: z.string() }), value)).output).toStrictEqual(value);
  }, 30_000);
  test("a typed catchall retains its validated values", async () => {
    const schema = z.object({ size: z.number() }).catchall(z.number());
    const value = { size: 5, count: 3 };
    expect((await run(schema, value)).output).toStrictEqual(value);
  }, 30_000);

  test("user fields named like internal metadata survive without overwriting the run", async () => {
    const value = { title: "T", runId: "my-run", nodeId: "my-node", iteration: 22, payload: "report" };
    expect((await run(z.looseObject({ title: z.string() }), value)).output).toStrictEqual(value);
  }, 30_000);

  test("a native agent sees the original public schema", async () => {
    const schema = z.looseObject({ title: z.string() });
    const value = { title: "T", owner: "sample" };
    const synthesizer = {
      ...member("synth", value),
      agent: {
        supportsNativeStructuredOutput: true,
        async generate(args?: unknown) {
          if (!args || typeof args !== "object" || !("outputSchema" in args) || args.outputSchema !== schema) {
            throw new Error("expected the caller's schema");
          }
          return { output: schema.parse(value) };
        },
      },
    };
    const result = await fuseWith({
      prompt: "Choose the release", panel: panelOf(), judge: member("judge", judged), schema, synthesizer, retries: 0,
    });
    expect(result.output).toStrictEqual(value);
  }, 30_000);

  test("a plain text agent can supply additional fields", async () => {
    const value = { title: "T", extra: "included" };
    const result = await fuseWith({
      prompt: "Choose the release",
      panel: panelOf(),
      judge: member("judge", judged),
      synthesizer: {
        id: "text", spec: "text",
        agent: { async generate() { return { text: JSON.stringify(value) }; } },
      },
      schema: z.looseObject({ title: z.string() }),
      retries: 0,
    });
    expect(result.output).toStrictEqual(value);
  }, 30_000);

  for (const native of [true, false]) {
    test(`structured output with native support set to ${native} keeps its extra fields`, async () => {
      const value = { title: "release", count: 8 };
      const agent = {
        supportsNativeStructuredOutput: native,
        async generate() { return native ? { _output: value } : { output: value }; },
      };
      const result = await fuseWith({
        prompt: "Choose the release", panel: panelOf(), judge: member("judge", judged),
        synthesizer: { id: "synth", spec: "synth", agent },
        schema: z.looseObject({ title: z.string() }), retries: 0,
      });
      expect(result.output).toStrictEqual(value);
    }, 30_000);
  }

  test("strict synthesis rejects undeclared agent fields", async () => {
    const schema = z.strictObject({ title: z.string() });
    await expect(run(schema, { title: "T", unrelated: 42 })).rejects.toThrow(/no synthesized output/);
  }, 30_000);

  test("two calls can share a loose schema without mixing their extra fields", async () => {
    const schema = z.looseObject({ title: z.string() });
    const first = { title: "T", labels: ["one"] };
    const second = { title: "T", labels: ["two"] };
    const results = await Promise.all([run(schema, first), run(schema, second)]);
    expect(results.map((result) => result.output)).toStrictEqual([first, second]);
  }, 30_000);
});
