/**
 * Havoc fuzz of `fuse()` (src/fusion.ts) through the REAL smithers runtime on a
 * temp database, with stub agents that misbehave the ways models do: a valid
 * object, a double-encoded object, JSON-string fields, a schema-invalid object,
 * an empty result, or a thrown error.
 *
 * The contract under attack: `fuse` resolves with a fully schema-valid result
 * exactly when the synthesizer's output is recoverable, rejects with a
 * `FusionError` otherwise (never another error type, never a hang), keeps
 * surviving panel rows in input order, and always removes its temp database.
 */
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FusionError } from "../../src/errors";
import { fuse } from "../../src/fusion";
import { judgment as judgmentSchema, panelResponse } from "../../src/schemas";
import type { AgentLike, PanelMember } from "../../src/types";
import type { Rng } from "../../verify/diff/prng";
import { check, type FuzzReport, type FuzzTarget } from "./harness";

type Behavior = "valid" | "double-encoded" | "field-strings" | "invalid" | "empty" | "throws";
const BEHAVIORS: Behavior[] = ["valid", "valid", "valid", "double-encoded", "field-strings", "invalid", "empty", "throws"];
const RECOVERABLE = new Set<Behavior>(["valid", "double-encoded", "field-strings"]);

const JUDGMENT = {
  consensus: ["agree"],
  contradictions: [{ topic: "t", positions: ["a", "b"] }],
  uniqueInsights: [{ model: "m", insight: "i" }],
  blindSpots: ["b"],
  recommendation: "rec",
  confidence: "high",
};

const EMPTY_JUDGMENT = { consensus: [], contradictions: [], uniqueInsights: [], blindSpots: [], recommendation: "", confidence: "low" };

function mangle(behavior: Behavior, value: Record<string, unknown>, holder: string, emptied: Record<string, unknown>): unknown {
  switch (behavior) {
    case "valid":
      return value;
    case "double-encoded":
      return { ...emptied, [holder]: JSON.stringify(value) };
    case "field-strings":
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === "object" && v !== null ? JSON.stringify(v) : v]));
    case "invalid":
      return { nope: 1 };
    default:
      return undefined;
  }
}

function agent(behavior: Behavior, value: Record<string, unknown>, holder: string, emptied: Record<string, unknown>): AgentLike {
  return {
    supportsNativeStructuredOutput: true,
    async generate() {
      if (behavior === "throws") throw new Error("model exploded");
      if (behavior === "empty") return {};
      return { output: mangle(behavior, value, holder, emptied) };
    },
  } as AgentLike;
}

export const target: FuzzTarget = {
  name: "fusion-havoc",
  attacks: "fuse(): real smithers run with misbehaving panel/judge/synthesizer agents",
  iterations: 40,
  async run(r, iterations): Promise<FuzzReport> {
    let checks = 0;
    for (let i = 0; i < iterations; i++) {
      const panelBehaviors = Array.from({ length: 1 + r.int(3) }, () => r.pick(BEHAVIORS));
      const judgeBehavior = r.pick(BEHAVIORS);
      const synthBehavior = r.pick(BEHAVIORS);
      // A valid synthesizer may answer with text that is itself JSON; it must come back verbatim.
      const answer =
        synthBehavior === "valid" && r.bool(0.4)
          ? r.pick(['{ "a": 1 }', '"quoted"', "[1, 2]", "  padded  ", "{not json", "null", "42"])
          : `answer ${i} ${r.int(1e9)}`;
      const panel: PanelMember[] = panelBehaviors.map((behavior, j) => ({
        id: `p${j}`,
        spec: `p${j}`,
        // `confidence` is optional: a panelist that omits it must still be kept.
        agent: agent(behavior, { model: `p${j}`, answer: `panel ${j}`, ...(r.bool() ? { confidence: "medium" } : {}) }, "answer", { model: "" }),
      }));
      const judge: PanelMember = { id: "judge", spec: "judge", agent: agent(judgeBehavior, JUDGMENT, "recommendation", { consensus: [], contradictions: [], uniqueInsights: [], blindSpots: [] }) };
      const synthesizer: PanelMember = { id: "synth", spec: "synth", agent: agent(synthBehavior, { answer, caveats: ["c"] }, "answer", { caveats: [] }) };
      const runId = `fuzz-${i}-${r.int(1e9)}`;
      const dbPath = join(tmpdir(), `smithers-fusions-${runId}.db`);
      const scenario = { panelBehaviors, judgeBehavior, synthBehavior };

      let result: Awaited<ReturnType<typeof fuse>> | undefined;
      let error: unknown;
      try {
        result = await fuse({ prompt: "q", panel, judge, synthesizer, runId, retries: 0, timeoutMs: 20_000 });
      } catch (e) {
        error = e;
      }

      if (RECOVERABLE.has(synthBehavior)) {
        check(result !== undefined, `fuse rejected although the synthesizer output was recoverable: ${String(error)}`, scenario);
        check(result.answer === answer, "fuse returned a different answer than the synthesizer produced", { scenario, got: result.answer });
        check(judgmentSchema.safeParse(result.judgment).success, "fuse returned a schema-invalid judgment", scenario);
        check(result.panel.every((row) => panelResponse.safeParse(row).success), "fuse returned a schema-invalid panel row", scenario);
        const wantModels = panelBehaviors.flatMap((behavior, j) => (RECOVERABLE.has(behavior) ? [`p${j}`] : []));
        check(JSON.stringify(result.panel.map((row) => row.model)) === JSON.stringify(wantModels), "panel rows are not exactly the recoverable panelists in input order", { scenario, got: result.panel.map((row) => row.model) });
        check(
          JSON.stringify(result.judgment) === JSON.stringify(RECOVERABLE.has(judgeBehavior) ? JUDGMENT : EMPTY_JUDGMENT),
          "judgment is not exactly the judge's (recoverable judge) or the empty fallback (failed judge)",
          { scenario, got: result.judgment },
        );
        checks += 6;
      } else {
        check(result === undefined, "fuse resolved although the synthesizer produced nothing usable", { scenario, result });
        check(error instanceof FusionError, `fuse rejected with a non-FusionError: ${String(error)}`, scenario);
        checks += 2;
      }
      for (const leftover of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}.logs`]) {
        check(!existsSync(leftover), "fuse leaked a temp file", { leftover, scenario });
      }
      checks += 1;
    }
    return { iterations, checks };
  },
};
