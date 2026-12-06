/**
 * Adversarial JSON fuzz of `safeCoerce` / `coerceToSchema` (src/coerce.ts).
 *
 * Two families:
 *  - RECOVERY: take a schema-valid value, mangle it the ways CLI harnesses do
 *    (whole value as a JSON string, object/array fields as JSON strings, the
 *    whole object nested in one field, sqlite metadata columns added) and
 *    require the coercer to return the original value exactly.
 *  - HOSTILE: arbitrary values (deep nesting, JSON-looking strings, cyclic
 *    objects, BigInt, `__proto__` keys, NaN) and require: `safeCoerce` never
 *    throws and returns `undefined` or a value the schema accepts;
 *    `coerceToSchema` returns such a value or throws a ZodError, nothing else.
 */
import type { z } from "zod";
import { coerceToSchema, safeCoerce } from "../../src/coerce";
import { finalAnswer, fix, implementation, judgment, panelResponse, plan, reviewVerdict } from "../../src/schemas";
import type { Rng } from "../../verify/diff/prng";
import { check, deepEqual, type FuzzReport, type FuzzTarget } from "./harness";

type AnySchema = z.ZodObject<z.ZodRawShape>;
type Gen = (r: Rng) => Record<string, unknown>;

const PLAIN = "abc XYZ019 .,;:!?'\"\\/-_()<>=+*&%$#@~\n\té日本🙂}]".split(/(?:)/u);

/** Text that does not start like JSON, so recovery is unambiguous. */
function plainText(r: Rng): string {
  const n = r.int(24);
  let out = "";
  for (let i = 0; i < n; i++) out += r.pick(PLAIN);
  const trimmed = out.trimStart();
  return /^[{["]/.test(trimmed) ? `x${out}` : out;
}

const list = <T>(r: Rng, max: number, item: (r: Rng) => T): T[] => Array.from({ length: r.int(max + 1) }, () => item(r));
const confidence = (r: Rng): string => r.pick(["low", "medium", "high"]);
const change = (r: Rng) => ({ file: plainText(r), description: plainText(r) });

const CASES: { name: string; schema: AnySchema; gen: Gen }[] = [
  {
    name: "panelResponse",
    schema: panelResponse as unknown as AnySchema,
    gen: (r) => ({ model: plainText(r), answer: plainText(r), ...(r.bool() ? { confidence: confidence(r) } : {}) }),
  },
  {
    name: "judgment",
    schema: judgment as unknown as AnySchema,
    gen: (r) => ({
      consensus: list(r, 3, plainText),
      contradictions: list(r, 2, (q) => ({ topic: plainText(q), positions: list(q, 3, plainText) })),
      uniqueInsights: list(r, 2, (q) => ({ model: plainText(q), insight: plainText(q) })),
      blindSpots: list(r, 3, plainText),
      recommendation: plainText(r),
      confidence: confidence(r),
    }),
  },
  { name: "finalAnswer", schema: finalAnswer as unknown as AnySchema, gen: (r) => ({ answer: plainText(r), caveats: list(r, 3, plainText) }) },
  {
    name: "plan",
    schema: plan as unknown as AnySchema,
    gen: (r) => ({
      steps: list(r, 3, (q) => ({ title: plainText(q), detail: plainText(q) })),
      risks: list(r, 3, plainText),
      files: list(r, 3, plainText),
    }),
  },
  { name: "implementation", schema: implementation as unknown as AnySchema, gen: (r) => ({ summary: plainText(r), changes: list(r, 3, change) }) },
  {
    name: "reviewVerdict",
    schema: reviewVerdict as unknown as AnySchema,
    gen: (r) => ({
      lgtm: r.bool(),
      summary: plainText(r),
      issues: list(r, 3, (q) => ({
        severity: q.pick(["low", "medium", "high", "critical"]),
        ...(q.bool() ? { file: plainText(q) } : {}),
        description: plainText(q),
      })),
    }),
  },
  { name: "fix", schema: fix as unknown as AnySchema, gen: (r) => ({ summary: plainText(r), changes: list(r, 3, change) }) },
];

const META = { run_id: "run-1", node_id: "synthesize", iteration: 0 };
const EMPTY_SIBLINGS: readonly unknown[] = [undefined, null, "", [], {}];

type Mangle = { name: string; apply(r: Rng, value: Record<string, unknown>, keys: string[]): unknown };

const stringifyFields = (r: Rng, value: Record<string, unknown>, all: boolean): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, typeof v === "object" && v !== null && (all || r.bool()) ? JSON.stringify(v) : v]),
  );

const nestInOneField = (r: Rng, value: Record<string, unknown>, keys: string[], asString: boolean): Record<string, unknown> => {
  const holder = r.pick(keys);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === holder) out[key] = asString ? JSON.stringify(value) : value;
    else {
      const filler = r.pick(EMPTY_SIBLINGS);
      if (filler !== undefined || r.bool()) out[key] = filler;
    }
  }
  return out;
};

const MANGLES: Mangle[] = [
  { name: "identity", apply: (_r, v) => v },
  { name: "whole-json-string", apply: (_r, v) => JSON.stringify(v) },
  { name: "whole-json-string-padded", apply: (r, v) => `${r.pick(["", " ", "\n", "\t "])}${JSON.stringify(v, null, r.int(3))}${r.pick(["", " ", "\n"])}` },
  { name: "all-fields-stringified", apply: (r, v) => stringifyFields(r, v, true) },
  { name: "some-fields-stringified", apply: (r, v) => stringifyFields(r, v, false) },
  { name: "nested-in-one-field-as-string", apply: (r, v, keys) => nestInOneField(r, v, keys, true) },
  { name: "nested-in-one-field-as-object", apply: (r, v, keys) => nestInOneField(r, v, keys, false) },
  { name: "row-with-metadata", apply: (r, v) => ({ ...stringifyFields(r, v, false), ...META }) },
  { name: "nested-with-metadata", apply: (r, v, keys) => ({ ...nestInOneField(r, v, keys, true), ...META }) },
];

function hostile(r: Rng, depth: number): unknown {
  switch (r.int(depth > 4 ? 9 : 15)) {
    case 0:
      return null;
    case 1:
      return undefined;
    case 2:
      return r.pick([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]);
    case 3:
      return r.bool();
    case 4:
      return plainText(r);
    case 5:
      return r.pick(['{"answer":"x","caveats":[]}', "[1,2", '"quoted"', "{", "[]", '{"__proto__":{"answer":"p"}}', " { } ", "null"]);
    case 6:
      return BigInt(r.int(1000));
    case 7:
      try {
        return JSON.stringify(hostile(r, depth + 1) ?? null, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
      } catch {
        return "{}"; // the nested value was cyclic
      }
    case 8: {
      const cyclic: Record<string, unknown> = { answer: "a" };
      cyclic.self = cyclic;
      return cyclic;
    }
    case 9:
    case 10:
      return list(r, 4, (q) => hostile(q, depth + 1));
    case 11:
      return JSON.parse('{"__proto__":{"answer":"polluted","caveats":[]},"constructor":"c"}') as unknown;
    default: {
      const keys = ["answer", "caveats", "model", "summary", "lgtm", "issues", "steps", "changes", "confidence", "run_id", "x"];
      const out: Record<string, unknown> = {};
      for (let i = r.int(5); i > 0; i--) out[r.pick(keys)] = hostile(r, depth + 1);
      return out;
    }
  }
}

function isZodError(e: unknown): boolean {
  return e instanceof Error && (e.name === "ZodError" || e.constructor.name === "ZodError" || e.name === "$ZodError");
}

export const target: FuzzTarget = {
  name: "coerce-json",
  attacks: "safeCoerce / coerceToSchema: recovery of harness-mangled output, hostile JSON",
  iterations: 60_000,
  run(r, iterations): FuzzReport {
    let checks = 0;
    for (let i = 0; i < iterations; i++) {
      const c = r.pick(CASES);
      const keys = Object.keys(c.schema.shape);
      if (r.bool(0.6)) {
        const value = c.gen(r);
        const canonical = c.schema.parse(value);
        const mangle = r.pick(MANGLES);
        const input = mangle.apply(r, value, keys);
        let got: unknown;
        try {
          got = safeCoerce(c.schema, input);
        } catch (e) {
          check(false, `safeCoerce threw on ${c.name}/${mangle.name}: ${String(e)}`, input);
        }
        check(deepEqual(got, canonical), `${c.name}/${mangle.name}: recovered value differs from the original`, { input, got, canonical });
        check(deepEqual(coerceToSchema(c.schema, input), canonical), `${c.name}/${mangle.name}: coerceToSchema differs`, input);
        checks += 2;
      } else {
        const input = hostile(r, 0);
        let got: unknown;
        try {
          got = safeCoerce(c.schema, input);
        } catch (e) {
          check(false, `safeCoerce threw on hostile ${c.name} input: ${String(e)}`, input);
        }
        check(got === undefined || c.schema.safeParse(got).success, `${c.name}: safeCoerce returned schema-invalid data`, { input, got });
        try {
          const strict = coerceToSchema(c.schema, input);
          check(c.schema.safeParse(strict).success, `${c.name}: coerceToSchema returned schema-invalid data`, { input, strict });
          check(got !== undefined, `${c.name}: coerceToSchema succeeded where safeCoerce gave up`, input);
        } catch (e) {
          check(isZodError(e), `${c.name}: coerceToSchema threw a non-Zod error: ${String(e)}`, input);
          check(got === undefined, `${c.name}: coerceToSchema threw where safeCoerce recovered`, input);
        }
        checks += 3;
      }
    }
    check(({} as Record<string, unknown>).answer === undefined, "Object.prototype was polluted");
    return { iterations, checks: checks + 1 };
  },
};
