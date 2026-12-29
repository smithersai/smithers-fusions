import type { z } from "zod";

/**
 * Recover a schema-valid value from the loosely-structured output a model
 * (especially a CLI harness without native structured output) produces.
 *
 * Coding-agent CLIs (codex/gemini/kimi) don't support native structured output;
 * smithers falls back to prompt-injection + text JSON extraction, which commonly
 * mangles the shape in predictable ways:
 *   - the whole value arrives as a JSON string;
 *   - the model nests the entire object inside one field
 *     (`{ answer: "{\"answer\":\"…\",\"caveats\":[]}", caveats: [] }`);
 *   - individual object/array fields arrive as JSON strings.
 *
 * A row read back from the durable store adds one more: an optional field that
 * was absent is stored as SQL NULL and arrives as `null`.
 *
 * This walks those recovery cases and returns the first variant that validates.
 * It only ever returns data that passes `schema` — it never fabricates fields.
 */
export function coerceToSchema<T>(schema: z.ZodType<T>, value: unknown): T {
  const recovered = tryCoerce(schema, value);
  if (recovered.ok) return recovered.data;
  // Nothing recovered — re-parse the best candidate so the caller gets a
  // precise ZodError describing exactly which field is wrong.
  return schema.parse(recovered.value);
}

/** Like {@link coerceToSchema} but returns `undefined` instead of throwing. */
export function safeCoerce<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  const recovered = tryCoerce(schema, value);
  return recovered.ok ? recovered.data : undefined;
}

type CoerceResult<T> = { ok: true; data: T } | { ok: false; value: unknown };

function tryCoerce<T>(schema: z.ZodType<T>, value: unknown): CoerceResult<T> {
  let candidate = value;

  // 1. Only decode whole-value text when the schema rejects the text itself.
  if (typeof value === "string") {
    const text = schema.safeParse(value);
    if (text.success) return { ok: true, data: text.data };
    const parsed = tryJson(value);
    // The parsed object can itself contain a double-encoded field.
    if (parsed !== undefined) candidate = parsed;
  }

  // 2. A single field holds the ENTIRE object (as an object or a JSON string).
  //    This is the double-encoding signature, checked before the direct parse:
  //    `{ answer: "{\"answer\":…,\"caveats\":[]}", caveats: [] }` validates
  //    directly (answer is a string) yet is semantically wrong.
  //
  //    Two guards keep this from silently destroying real data (it runs before
  //    the direct parse, so it must be conservative):
  //      - AMBIGUITY: if more than one field's value validates against the whole
  //        schema, which one is the "real" payload is undecidable — fall through
  //        to the direct parse instead of picking by key order.
  //      - DATA LOSS: only unwrap when every OTHER field is empty/degenerate.
  //        In a genuine double-encode the model dumped everything into one field
  //        and left the siblings empty; if a sibling carries real content,
  //        unwrapping would drop it, so the top-level object is kept as-is.
  if (isPlainObject(candidate)) {
    const shape = objectShape(schema);
    const fieldKeys = schemaFieldKeys(schema);
    const matches: { key: string; inner: Record<string, unknown> }[] = [];
    for (const [key, field] of Object.entries(candidate)) {
      const inner = isPlainObject(field) ? field : typeof field === "string" ? tryJson(field) : undefined;
      if (!isPlainObject(inner)) continue;
      // All-optional schemas can accept unrelated objects by discarding every
      // key. A real wrapper must name a payload field, and an object that
      // belongs in this field is data even if its keys overlap the parent.
      if (fieldKeys.size && !Object.keys(inner).some((name) => fieldKeys.has(name))) continue;
      if (accepts(shape?.[key], inner)) continue;
      if (schema.safeParse(inner).success) matches.push({ key, inner });
    }
    if (matches.length === 1) {
      const { key, inner } = matches[0]!;
      // "Empty siblings" considers only schema-declared fields — persisted rows
      // carry non-schema metadata columns (run_id, node_id, iteration) that are
      // not part of the payload and must not block a genuine unwrap.
      const isSibling = (k: string): boolean => k !== key && (fieldKeys.size === 0 || fieldKeys.has(k));
      const siblingsEmpty = Object.entries(candidate).every(([k, v]) => !isSibling(k) || isEmptyish(v));
      if (siblingsEmpty) return { ok: true, data: schema.parse(inner) };
    }
  }

  // Try the original shape, then repair individual fields.
  const attempt = (c: unknown): CoerceResult<T> | undefined => {
    // 3. Already valid as-is.
    const direct = schema.safeParse(c);
    if (direct.success) return { ok: true, data: direct.data };

    // 4. Repair structured fields and text together. Use the failed parse
    // to avoid running field transforms separately or changing valid siblings.
    if (isPlainObject(c)) {
      const invalid = new Set(direct.error.issues.map((issue) => issue.path[0]));
      const stringKeys = stringFieldKeys(schema);
      const fixed: Record<string, unknown> = {};
      let changed = false;
      for (const [key, field] of Object.entries(c)) {
        let next = field;
        if (!invalid.has(key)) {
          fixed[key] = field;
          continue;
        }
        if (stringKeys.has(key)) {
          if (isPlainObject(field) || Array.isArray(field)) next = tryStringify(field) ?? field;
        } else if (typeof field === "string") {
          const parsed = tryJson(field);
          if (isPlainObject(parsed) || Array.isArray(parsed)) next = parsed;
        }
        fixed[key] = next;
        if (next !== field) changed = true;
      }
      if (changed) {
        const r = schema.safeParse(fixed);
        if (r.success) return { ok: true, data: r.data };
      }
    }

    return undefined;
  };

  const recovered = attempt(candidate);
  if (recovered) return recovered;

  // 5. A persisted row encodes an ABSENT optional field as SQL NULL, which reads
  //    back as `null`; `z.string().optional()` rejects `null`. Drop null-valued
  //    keys and retry field recovery. A null the field's own schema accepts
  //    (`.nullable()`) is real data and is kept.
  if (isPlainObject(candidate)) {
    const shape = objectShape(schema);
    const entries = Object.entries(candidate).filter(([key, field]) => field !== null || accepts(shape?.[key], null));
    if (entries.length !== Object.keys(candidate).length) {
      const withoutNulls = attempt(Object.fromEntries(entries));
      if (withoutNulls) return withoutNulls;
    }
  }

  return { ok: false, value: candidate };
}

/** A value carrying no real information — safe to discard when unwrapping. */
function isEmptyish(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

type SchemaDef = { type?: string; innerType?: unknown; shape?: Record<string, unknown> };
const wrappers = new Set(["optional", "nullable", "default", "prefault", "readonly", "nonoptional"]);

function unwrappedDef(schema: unknown): SchemaDef | undefined {
  const defOf = (s: unknown) => (s as { _zod?: { def?: SchemaDef } } | undefined)?._zod?.def;
  let def = defOf(schema);
  while (def?.innerType && wrappers.has(def.type ?? "")) def = defOf(def.innerType);
  return def;
}

function objectShape(schema: z.ZodType<unknown>): Record<string, unknown> | undefined {
  return unwrappedDef(schema)?.shape;
}

function accepts(field: unknown, value: unknown): boolean {
  const candidate = field as { safeParse?: (value: unknown) => { success: boolean } } | undefined;
  return typeof candidate?.safeParse === "function" && candidate.safeParse(value).success;
}

/** All declared field keys; empty for non-object schemas. */
function schemaFieldKeys(schema: z.ZodType<unknown>): Set<string> {
  const shape = objectShape(schema);
  return new Set(shape ? Object.keys(shape) : []);
}

/**
 * Keys whose schema field is (possibly optional/nullable) a string. Reads the
 * zod v4 internal `_zod.def` shape — the same surface smithers depends on — and
 * degrades to an empty set for non-object schemas.
 */
function stringFieldKeys(schema: z.ZodType<unknown>): Set<string> {
  const keys = new Set<string>();
  const shape = objectShape(schema);
  if (!shape) return keys;
  for (const [key, field] of Object.entries(shape)) {
    if (isStringSchema(field)) keys.add(key);
  }
  return keys;
}

function isStringSchema(field: unknown): boolean {
  return unwrappedDef(field)?.type === "string";
}

/**
 * `JSON.stringify` that reports failure instead of throwing. A cyclic object or
 * a BigInt makes `JSON.stringify` throw a TypeError; without this, `safeCoerce`
 * (documented to return `undefined`, never throw) threw on such a field.
 */
function tryStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function tryJson(value: string): unknown {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  const first = trimmed[0];
  if (first !== "{" && first !== "[" && first !== '"') return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
