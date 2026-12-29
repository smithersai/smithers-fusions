import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { coerceToSchema, safeCoerce } from "../../src/coerce";
import { finalAnswer, judgment, panelResponse, reviewVerdict } from "../../src/schemas";

const fa = finalAnswer;

describe("coerceToSchema", () => {
  test("passes a value that already matches the schema", () => {
    expect(coerceToSchema(fa, { answer: "hi", caveats: [] })).toEqual({ answer: "hi", caveats: [] });
  });

  test("parses a value that is a JSON string of the whole object", () => {
    expect(coerceToSchema(fa, JSON.stringify({ answer: "hi", caveats: ["c"] }))).toEqual({
      answer: "hi",
      caveats: ["c"],
    });
  });

  test("recovers when the model nested the whole object inside a string field (the observed synth bug)", () => {
    const mangled = {
      answer: JSON.stringify({ answer: "A mutex enforces mutual exclusion.", caveats: ["x"] }),
      caveats: [],
    };
    expect(coerceToSchema(fa, mangled)).toEqual({
      answer: "A mutex enforces mutual exclusion.",
      caveats: ["x"],
    });
  });

  test("recovers when a field holds the whole object as an already-parsed object", () => {
    // Mirrors outputs.ts parseJsonLike having already JSON-parsed the TEXT column.
    const mangled = { answer: { answer: "real", caveats: [] }, caveats: [] };
    expect(coerceToSchema(fa, mangled)).toEqual({ answer: "real", caveats: [] });
  });

  test("recovers per-field stringified JSON (array field arrives as a string)", () => {
    const schema = z.object({ tags: z.array(z.string()), n: z.number() });
    expect(coerceToSchema(schema, { tags: '["a","b"]', n: 2 })).toEqual({ tags: ["a", "b"], n: 2 });
  });

  test("recovers a complex nested judgment double-encoded into one field", () => {
    const real = {
      consensus: ["agree"],
      contradictions: [],
      uniqueInsights: [],
      blindSpots: [],
      recommendation: "ship it",
      confidence: "high" as const,
    };
    const mangled = { consensus: JSON.stringify(real) };
    expect(coerceToSchema(judgment, mangled)).toEqual(real);
  });

  test("throws a precise ZodError when nothing recovers", () => {
    expect(() => coerceToSchema(fa, { answer: 123, caveats: "nope" })).toThrow();
  });

  test("does not fabricate fields — partial data still fails", () => {
    expect(() => coerceToSchema(fa, { answer: "only answer" })).toThrow();
  });

  // [8] An already-valid object must NOT be silently replaced by an inner
  // self-similar object when a sibling field carries real data. Here `answer`
  // legitimately holds JSON of the same shape, but `caveats` has real content —
  // unwrapping would drop it. The faithful reading keeps the top-level object.
  test("keeps an already-valid object when a sibling field carries real data", () => {
    const innerJson = JSON.stringify({ answer: "x", caveats: [] });
    const value = { answer: innerJson, caveats: ["a real caveat"] };
    expect(coerceToSchema(fa, value)).toEqual(value);
  });

  // [9] outputs.parseJsonLike eagerly turns a JSON-looking string column into an
  // object before coerce runs. When the schema field is a string, coerce must
  // re-stringify it back rather than failing — a legitimately JSON answer.
  test("re-stringifies an object that arrived where the schema expects a string", () => {
    const value = { answer: { port: 8080, host: "localhost" }, caveats: [] };
    expect(coerceToSchema(fa, value)).toEqual({
      answer: JSON.stringify({ port: 8080, host: "localhost" }),
      caveats: [],
    });
  });

  test("keeps the outer value when two nested payloads validate", () => {
    const schema = z.object({ note: z.string().optional() });
    // Metadata keys do not count as siblings. Both payloads must participate
    // in the ambiguity check even though Zod drops the metadata field.
    const note = '{"note":"first"}';
    const metadata = '{"note":"second"}';
    for (const value of [{ note, metadata }, { metadata, note }]) {
      expect(coerceToSchema(schema, value)).toEqual({ note });
    }
  });

  test("preserves valid top-level text even when it looks like JSON", () => {
    for (const text of ['{"note":1}', '["a"]', "null", "false", '"a"']) {
      expect(coerceToSchema(z.string(), text)).toBe(text);
      expect(safeCoerce(z.string(), text)).toBe(text);
    }
  });

  test("repairs only invalid fields and preserves JSON-looking prose", () => {
    const tags = z.array(z.string());
    const input = { note: '{"x":1}', tags: '["y"]' };
    for (const note of [z.unknown(), z.union([z.string(), z.number()])]) {
      expect(coerceToSchema(z.object({ note, tags }), input)).toEqual({ ...input, tags: ["y"] });
    }
    const transformed = z.object({ note: z.string().transform((t) => t.toUpperCase()), tags });
    expect(coerceToSchema(transformed, input)).toEqual({ note: '{"X":1}', tags: ["y"] });
  });

  // [11] A whole-value JSON string that parses to an object which does NOT validate
  // directly (its `answer` field is an object, not a string). Step 1 parses it but
  // the direct parse of step 1 fails, so the parsed object becomes the candidate
  // and step 4 re-stringifies the object-valued string field to recover. (lines 43-44)
  test("parses a JSON string whose object needs step-4 re-stringification to validate", () => {
    const value = JSON.stringify({ answer: { port: 8080 }, caveats: [] });
    expect(coerceToSchema(fa, value)).toEqual({
      answer: JSON.stringify({ port: 8080 }),
      caveats: [],
    });
  });

  // [12] The step-2 "siblings empty" check must treat "" , null, and {} as empty so
  // a genuine single-field unwrap still proceeds when siblings are degenerate.
  // (isEmptyish lines 136-137 and the "" / null branches of 134)
  test("unwraps a single nested field even when siblings are empty-string/null/empty-object", () => {
    const schema = z.object({
      payload: z.string(),
      a: z.string().optional(),
      b: z.string().optional(),
      c: z.record(z.string(), z.unknown()).optional(),
    });
    const inner = { payload: "real", a: undefined, b: undefined, c: undefined };
    // Put the whole valid object (as JSON) in `payload`; siblings are "", null, {}.
    const value = {
      payload: JSON.stringify(inner),
      a: "",
      b: null,
      c: {},
    };
    expect(coerceToSchema(schema, value)).toEqual(inner);
  });

  test("scalar siblings preserve the outer payload regardless of key order or durable row metadata", () => {
    const schema = z.object({ answer: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) });
    const answer = JSON.stringify({ answer: "inner", value: "replacement" });
    for (const value of [false, true, 0, -1, 0.5, " ", "0", "false", "雪"]) {
      for (const outer of [{ answer, value }, { value, answer }]) {
        const stored = { nodeId: "plan-synth", __smithersProvenanceSeq: 0, ...outer };
        expect(coerceToSchema(schema, stored)).toEqual(outer);
        expect(coerceToSchema(schema, JSON.stringify(stored))).toEqual(outer);
      }
    }
  });

  // [13] isStringSchema must unwrap an optional() wrapper to find the inner string,
  // so step 4 re-stringifies an object that arrived in an optional string field.
  // (the unwrap loop body, line 170)
  test("re-stringifies an object in an OPTIONAL string field (unwraps the optional wrapper)", () => {
    const schema = z.object({ note: z.string().optional(), n: z.number() });
    const value = { note: { a: 1 }, n: 3 };
    expect(coerceToSchema(schema, value)).toEqual({ note: JSON.stringify({ a: 1 }), n: 3 });
  });

  // [14] tryJson must swallow a SyntaxError from malformed JSON that starts with a
  // JSON-ish character, returning the original string unchanged. (catch, lines 182-183)
  test("leaves a malformed JSON-looking string field untouched (tryJson catch path)", () => {
    const value = { answer: "{ not valid json", caveats: [] };
    expect(coerceToSchema(fa, value)).toEqual({ answer: "{ not valid json", caveats: [] });
  });
});

describe("safeCoerce", () => {
  test("returns undefined instead of throwing on unrecoverable input", () => {
    expect(safeCoerce(fa, { totally: "wrong" })).toBeUndefined();
    expect(safeCoerce(fa, undefined)).toBeUndefined();
    expect(safeCoerce(fa, null)).toBeUndefined();
  });

  test("returns the recovered value when possible", () => {
    expect(safeCoerce(fa, { answer: "ok", caveats: [] })).toEqual({ answer: "ok", caveats: [] });
  });
});

describe("unserializable values (regression: safeCoerce threw a TypeError)", () => {
  test("a cyclic object in a string field yields undefined, not a throw", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(safeCoerce(finalAnswer, { answer: cyclic, caveats: [] })).toBeUndefined();
  });

  test("a BigInt nested in a string field yields undefined, not a throw", () => {
    expect(safeCoerce(finalAnswer, { answer: { n: 1n }, caveats: [] })).toBeUndefined();
    expect(safeCoerce(finalAnswer, { answer: [1n], caveats: [] })).toBeUndefined();
  });

  test("coerceToSchema reports such a value as a ZodError", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => coerceToSchema(finalAnswer, { answer: cyclic, caveats: [] })).toThrow(/expected string/i);
  });
});

describe("SQL NULL for an absent optional field (regression: the row was dropped)", () => {
  test("a panel row whose optional confidence reads back as null is recovered", () => {
    // Before the fix this returned undefined, so a panelist that omitted
    // `confidence` vanished from FuseResult.panel and from the judge prompt.
    expect(safeCoerce(panelResponse, { model: "m", answer: "a", confidence: null })).toEqual({ model: "m", answer: "a" });
    expect(safeCoerce(panelResponse, { run_id: "r", node_id: "n", iteration: 0, model: "m", answer: "a", confidence: null })).toEqual({
      model: "m",
      answer: "a",
    });
  });

  test("null-stripping composes with JSON-string fields", () => {
    expect(
      safeCoerce(reviewVerdict, { lgtm: false, summary: "s", issues: '[{"severity":"high","file":null,"description":"d"}]' }),
    ).toBeUndefined(); // a null INSIDE a nested value is not a missing column: left for the schema to reject
    expect(safeCoerce(panelResponse, { model: "m", answer: { a: 1 }, confidence: null })).toEqual({ model: "m", answer: '{"a":1}' });
  });

  test("a null in a REQUIRED field is still rejected", () => {
    expect(safeCoerce(panelResponse, { model: null, answer: "a" })).toBeUndefined();
    expect(() => coerceToSchema(finalAnswer, { answer: null, caveats: [] })).toThrow();
  });

  test("a schema that accepts null keeps it", () => {
    const nullable = z.object({ note: z.string().nullable(), tag: z.string().optional() });
    expect(safeCoerce(nullable, { note: null, tag: null })).toEqual({ note: null });
  });
});

describe("lossless schema-sensitive recovery", () => {
  const optionalFields = z.object({ note: z.string().optional(), tag: z.string().optional() });

  test("keeps literal JSON text when every field is optional", () => {
    const value = { note: '{"port":8080}' };
    expect(coerceToSchema(optionalFields, value)).toEqual(value);
  });

  test("keeps a literal '{}' string while dropping a null optional sibling", () => {
    expect(coerceToSchema(optionalFields, { note: "{}", tag: null })).toEqual({ note: "{}" });
  });

  test("keeps a valid optional nested object that shares a field name with its parent", () => {
    const schema = z.object({
      title: z.string().optional(),
      meta: z.object({ title: z.string().optional() }).optional(),
    });
    const value = { meta: { title: "x" } };
    expect(coerceToSchema(schema, value)).toEqual(value);
  });

  test("unwraps one genuine all-optional payload but keeps two ambiguous ones", () => {
    expect(coerceToSchema(optionalFields, { note: '{"note":"real","tag":"t"}', tag: null })).toEqual({
      note: "real",
      tag: "t",
    });
    const ambiguous = { note: '{"note":"x"}', tag: '{"tag":"y"}' };
    expect(coerceToSchema(optionalFields, ambiguous)).toEqual(ambiguous);
  });

  test("preserves a literal JSON answer exactly while parsing a stringified array", () => {
    const answer = '{ "port": 8080 }';
    expect(coerceToSchema(fa, { answer, caveats: '["x"]' })).toEqual({ answer, caveats: ["x"] });
  });

  test("unwraps a double-encoded payload inside a whole-value JSON string", () => {
    const real = { answer: "real", caveats: ["x"] };
    const value = JSON.stringify({ answer: JSON.stringify(real), caveats: [] });
    expect(coerceToSchema(fa, value)).toEqual(real);
  });

  test("re-stringifies a string field beneath an optional root schema", () => {
    expect(safeCoerce(panelResponse.optional(), { model: "m", answer: { a: 1 } })).toEqual({
      model: "m",
      answer: '{"a":1}',
    });
  });

  test("keeps nullable nulls and drops optional nulls beneath a readonly root schema", () => {
    const schema = z.object({ note: z.string().nullable(), tag: z.string().optional() }).readonly();
    expect(safeCoerce(schema, { note: null, tag: null })).toEqual({ note: null });
  });

  test("re-stringifies a string field beneath nested nullable/optional/readonly wrappers", () => {
    const schema = z.object({ note: z.string().nullable().optional().readonly(), n: z.number() });
    expect(safeCoerce(schema, { note: { a: 1 }, n: 3 })).toEqual({ note: '{"a":1}', n: 3 });
  });

  test("reports the exact nested field when a parsed JSON string fails validation", () => {
    const value = JSON.stringify({
      lgtm: false,
      summary: "s",
      issues: [{ severity: "fatal", description: "d" }],
    });
    expect(safeCoerce(reviewVerdict, value)).toBeUndefined();

    let error: unknown;
    try {
      coerceToSchema(reviewVerdict, value);
    } catch (cause) {
      error = cause;
    }
    expect(error).toBeInstanceOf(z.ZodError);
    if (error instanceof z.ZodError) expect(error.issues.map((issue) => issue.path)).toEqual([["issues", 0, "severity"]]);
  });
});

describe("nested custom synthesis", () => {
  const config = z.object({
    limits: z.object({ rps: z.number() }).optional(),
    note: z.string().optional(),
  });
  for (const value of [{ limits: { rps: 10 } }, { limits: '{"rps":10}' }, { limits: { rps: 10 }, note: null }]) {
    test(`retains the optional object in ${JSON.stringify(value)}`, () => {
      expect(coerceToSchema(config, value)).toStrictEqual({ limits: { rps: 10 } });
    });
  }

  test("combines an already-decoded text field with an encoded array", () => {
    expect(coerceToSchema(fa, { answer: { port: 8080 }, caveats: '["check"]' }))
      .toEqual({ answer: '{"port":8080}', caveats: ["check"] });
  });
});
