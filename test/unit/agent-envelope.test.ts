import { expect, test } from "bun:test";
import { SmithersErrorInstance } from "smithers-orchestrator";
import { z } from "zod";
import { schemaFailFastAgent } from "../../src/fusion";
import { finalAnswer, implementation, judgment, panelResponse, plan, reviewVerdict } from "../../src/schemas";
import type { AgentLike } from "../../src/types";

const stub = (result: unknown): AgentLike => ({ async generate() { return result; } });
const check = (result: unknown, outputSchema: unknown = finalAnswer) =>
  schemaFailFastAgent(stub(result)).generate({ outputSchema });
const answer = { answer: "proceed", caveats: ["review first"] };
const encoded = { answer: "proceed", caveats: '["review first"]' };

test("a wrapper is reused for the same injected model object", () => {
  const agent = stub({});
  expect(schemaFailFastAgent(agent)).toBe(schemaFailFastAgent(agent));
});

test("the wrapper cache separates distinct panelists with the same model ID", () => {
  const a = { ...stub({}), id: "shared" }, b = { ...stub({}), id: "shared" };
  expect(schemaFailFastAgent(a)).not.toBe(schemaFailFastAgent(b));
});

test("reading model metadata never starts generation and reflects subsequent changes", () => {
  const agent = { id: "m", model: "first", async generate() { throw new Error("unexpected generation"); } };
  const wrapped = schemaFailFastAgent(agent);
  agent.model = "second";
  expect(wrapped.id).toBe("m");
  expect(wrapped.model).toBe("second");
});

test("a detached generator keeps the original agent as its receiver", async () => {
  class Local {
    #answer = answer;
    async generate() { return { output: this.#answer }; }
  }
  const { generate } = schemaFailFastAgent(new Local());
  expect(await generate({ outputSchema: finalAnswer })).toEqual({ output: answer });
});

test("generation arguments retain identity and custom harness fields", async () => {
  const args = Object.freeze({ prompt: "ask", trace: { id: 3 }, outputSchema: finalAnswer });
  const seen: unknown[] = [];
  const wrapped = schemaFailFastAgent({ async generate(arg) { seen.push(arg); return { output: answer }; } });
  await wrapped.generate(args);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toBe(args);
});

test("an agent rejection is not rewritten as a schema violation", async () => {
  const error = new Error("local stub stopped");
  const agent = schemaFailFastAgent({ async generate() { throw error; } });
  await expect(agent.generate({ outputSchema: finalAnswer })).rejects.toBe(error);
});

test("without output instructions, the exact provider response passes through", async () => {
  const raw = { output: encoded };
  expect(await schemaFailFastAgent(stub(raw)).generate()).toBe(raw);
});

test("a non-parser output hint cannot trigger coercion", async () => {
  const raw = { output: encoded };
  expect(await check(raw, { safeParse: false })).toBe(raw);
});

test("text-only output remains available to the downstream text extractor", async () => {
  const raw = { output: JSON.stringify(answer), text: "transcript" };
  expect(await check(raw)).toBe(raw);
});

test("a partial tool response with no output field is not a failed synthesis", async () => {
  const raw = { toolCalls: [{ id: "local" }], usage: { tokens: 2 } };
  expect(await check(raw)).toBe(raw);
});

test("a null provider response does not cause a property access error", async () => {
  expect(await check(null)).toBeNull();
});

test("the internal output takes precedence without rewriting the public mirror", async () => {
  const mirror = { note: "untouched" };
  const result = await check({ _output: encoded, output: mirror });
  expect(result).toEqual({ _output: answer, output: mirror });
});

test("a null internal output falls back to the public output", async () => {
  expect(await check({ _output: null, output: encoded })).toEqual({ _output: null, output: answer });
});

test("invalid internal output cannot be masked by a valid public mirror", async () => {
  await expect(check({ _output: { caveats: [] }, output: answer })).rejects.toBeInstanceOf(SmithersErrorInstance);
});

test("a recovered result preserves outer metadata without changing frozen provider output", async () => {
  const usage = Object.freeze({ total: 17 });
  const raw = Object.freeze({ usage, output: Object.freeze({ ...encoded }) });
  const result = await check(raw) as { usage: unknown; output: unknown };
  expect(result.usage).toBe(usage);
  expect(result.output).toEqual(answer);
  expect(raw.output.caveats).toBe('["review first"]');
});

test("schema stripping is confined to payload fields, not the surrounding provider envelope", async () => {
  const raw = { id: "response", output: { ...answer, id: "internal" } };
  expect(await check(raw)).toEqual({ id: "response", output: answer });
});

test("structured list output is checked against the requested element schema", async () => {
  await expect(check({ output: [answer, { answer: "no caveats" }] }, z.array(finalAnswer)))
    .rejects.toBeInstanceOf(SmithersErrorInstance);
});

test("invalid structured output is rejected without issuing a second call", async () => {
  let calls = 0;
  const agent = schemaFailFastAgent({ async generate() { calls++; return { output: {} }; } });
  await expect(agent.generate({ outputSchema: plan })).rejects.toThrow(/failed schema validation/);
  expect(calls).toBe(1);
});

test("a bad response does not cache failure across later requests", async () => {
  const outputs = [{}, encoded];
  const wrapped = schemaFailFastAgent({ async generate() { return { output: outputs.shift() }; } });
  await expect(wrapped.generate({ outputSchema: finalAnswer })).rejects.toBeInstanceOf(SmithersErrorInstance);
  expect(await wrapped.generate({ outputSchema: finalAnswer })).toEqual({ output: answer });
});

test("concurrent responses on one agent use the requesting phase's schema", async () => {
  const agent = schemaFailFastAgent({
    async generate(args) {
      const { phase } = args as { phase: string };
      if (phase === "plan") {
        await Promise.resolve();
        return { output: { steps: "[]", files: "[]", risks: "[]" } };
      }
      return { output: encoded };
    },
  });
  expect(await Promise.all([
    agent.generate({ phase: "plan", outputSchema: plan }),
    agent.generate({ phase: "answer", outputSchema: finalAnswer }),
  ])).toEqual([{ output: { steps: [], files: [], risks: [] } }, { output: answer }]);
});

test("the provider may return a judgment wrapped inside its recommendation", async () => {
  const result = {
    recommendation: "preserve both", confidence: "medium", consensus: ["a"],
    contradictions: [{ topic: "timing", positions: ["now", "later"] }],
    uniqueInsights: [{ model: "panel-2", insight: "timezone" }], blindSpots: ["clock"],
  };
  const raw = { recommendation: JSON.stringify(result), consensus: [], runId: "metadata" };
  expect(await check({ output: raw }, judgment)).toEqual({ output: result });
});

test("an absent confidence is omitted while a panel answer keeps JSON-looking prose", async () => {
  const text = '{"sample":42}';
  const raw = { model: "offline", answer: text, confidence: null };
  expect(await check({ output: raw }, panelResponse)).toEqual({ output: { model: "offline", answer: text } });
});

test("a real caveat prevents discarding the surrounding synthesis as an empty envelope", async () => {
  const outer = { answer: JSON.stringify(answer), caveats: ["additional evidence"] };
  expect(await check({ output: outer })).toEqual({ output: outer });
});

test("review verdicts cannot turn a textual false into an approval", async () => {
  await expect(check({ output: { lgtm: "false", summary: "revisit", issues: [] } }, reviewVerdict))
    .rejects.toBeInstanceOf(SmithersErrorInstance);
});

test("mixed structured summary and encoded change list are repaired together", async () => {
  const changes = [{ file: "notes.ts", description: "sort" }];
  const raw = { summary: { edited: 1 }, changes: JSON.stringify(changes) };
  expect(await check({ output: raw }, implementation)).toEqual({ output: { summary: '{"edited":1}', changes } });
});

test("every subset of a judgment's independently encoded lists recovers the same evidence", async () => {
  const result = {
    recommendation: "compare", confidence: "high", consensus: ["a", "b"], blindSpots: ["c"],
    uniqueInsights: [{ model: "m", insight: "d" }], contradictions: [{ topic: "timing", positions: ["x", "y"] }],
  };
  const fields = ["consensus", "blindSpots", "uniqueInsights", "contradictions"] as const;
  for (let mask = 0; mask < 1 << fields.length; mask++) {
    const wire: Record<string, unknown> = { ...result };
    fields.forEach((field, i) => {
      if (mask & (1 << i)) wire[field] = JSON.stringify(result[field]);
    });
    expect(await check({ output: wire }, judgment)).toEqual({ output: result });
  }
});
