/**
 * Vector generators and the TypeScript side of the Lean <-> TS differential
 * check. Each family returns, per vector, the line sent to the Lean oracle
 * (`fusions-lean-ref`) and the answer the PRODUCTION code gives, in the same
 * tab-separated format the oracle prints.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountsFilePath, getAccount } from "@smithers-orchestrator/accounts";
import { assignPanelIds, defaultJudge, defaultPanel, resolveAgent, resolveModelSpec } from "../../src/agents";
import { deriveStateFromOutputs } from "../../src/engine";
import { NoModelsError } from "../../src/errors";
import { MAX_REVIEW_ITERATIONS } from "../../src/pipeline";
import type { Rng } from "./prng";

export type Vector = { line: string; expected: string };

type Row = Record<string, unknown> & { nodeId?: string };

const STATUSES = [
  "-",
  "running",
  "finished",
  "failed",
  "cancelled",
  "continued",
  "waiting-approval",
  "waiting-event",
  "waiting-timer",
] as const;

const GATES = ["u", "a", "d"] as const;
const REVIEWS = ["n", "t", "f"] as const;

/** Values that are not `=== true`: how a denied gate / non-LGTM verdict can be stored. */
const NOT_TRUE: readonly unknown[] = [false, undefined, null, 0, 1, "true", "false", {}];

function shuffle<T>(r: Rng, xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = r.int(i + 1);
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

/** Cells for a run that followed the pipeline for a random number of steps. */
function structuredCells(r: Rng): string[] {
  const cells: string[] = ["0", "u", "0", "u"];
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) cells.push("n", "u", "0", "u");
  let budget = r.int(4 + 4 * MAX_REVIEW_ITERATIONS + 2);
  const step = (index: number, value: string): boolean => {
    if (budget-- <= 0) return false;
    cells[index] = value;
    return true;
  };
  if (!step(0, "1")) return cells;
  if (!step(1, r.bool(0.92) ? "a" : "d")) return cells;
  if (!step(2, "1")) return cells;
  if (!step(3, r.bool(0.92) ? "a" : "d")) return cells;
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
    const base = 4 + 4 * k;
    if (!step(base, r.bool(0.08) ? "t" : "f")) return cells;
    if (!step(base + 1, r.bool(0.95) ? "a" : "d")) return cells;
    if (!step(base + 2, "1")) return cells;
    if (!step(base + 3, r.bool(0.95) ? "a" : "d")) return cells;
  }
  return cells;
}

function randomCells(r: Rng): string[] {
  const cells: string[] = [r.bool(0.8) ? "1" : "0", r.pick(GATES), r.bool(0.8) ? "1" : "0", r.pick(GATES)];
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
    cells.push(r.pick(REVIEWS), r.pick(GATES), r.bool() ? "1" : "0", r.pick(GATES));
  }
  return cells;
}

function gateRow(r: Rng, nodeId: string, cell: string): Row[] {
  if (cell === "u") return [];
  return [{ nodeId, approved: cell === "a" ? true : r.pick(NOT_TRUE), note: "fuzz" }];
}

/** Materialize abstract cells as the persisted rows `deriveStateFromOutputs` reads. */
export function outputsFromCells(r: Rng, cells: readonly string[]): Record<string, Row[]> {
  const plan: Row[] = [];
  const implementation: Row[] = [];
  const reviewVerdict: Row[] = [];
  const fix: Row[] = [];
  const gate: Row[] = [];
  if (cells[0] === "1") plan.push({ nodeId: "plan-synth", tag: "plan", steps: [] });
  gate.push(...gateRow(r, "plan-gate", cells[1]!));
  if (cells[2] === "1") implementation.push({ nodeId: "impl-synth", tag: "impl", summary: "s" });
  gate.push(...gateRow(r, "impl-gate", cells[3]!));
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
    const base = 4 + 4 * k;
    const review = cells[base]!;
    if (review !== "n") {
      reviewVerdict.push({
        nodeId: `review-${k}-synth`,
        tag: `review-${k}`,
        lgtm: review === "t" ? true : r.pick(NOT_TRUE),
      });
    }
    gate.push(...gateRow(r, `review-${k}-gate`, cells[base + 1]!));
    if (cells[base + 2] === "1") fix.push({ nodeId: `fix-${k}-synth`, tag: `fix-${k}`, summary: "f" });
    gate.push(...gateRow(r, `fix-${k}-gate`, cells[base + 3]!));
  }
  // Noise the deriver must ignore: rows of other nodes, in every table.
  const noise = (table: Row[], ids: string[]): void => {
    for (const nodeId of ids) if (r.bool(0.3)) table.push({ nodeId, tag: "noise", approved: true, lgtm: true });
  };
  noise(plan, ["plan-judge", "plan-p-0", "plan-synth-2"]);
  noise(implementation, ["impl-judge", "impl-p-1"]);
  noise(reviewVerdict, ["review-0-judge", `review-${MAX_REVIEW_ITERATIONS}-synth`, "review--1-synth"]);
  noise(fix, ["fix-0-judge", `fix-${MAX_REVIEW_ITERATIONS}-synth`, "fix--1-synth"]);
  noise(gate, ["plan-gate-2", "gate", `review-${MAX_REVIEW_ITERATIONS}-gate`, "fix--1-gate"]);
  return {
    plan: shuffle(r, plan),
    implementation: shuffle(r, implementation),
    reviewVerdict: shuffle(r, reviewVerdict),
    fix: shuffle(r, fix),
    gate: shuffle(r, gate),
    panelResponse: [{ nodeId: "plan-p-0", tag: "noise" }],
  };
}

export function deriveVector(r: Rng): Vector {
  const cells = r.bool(0.6) ? structuredCells(r) : randomCells(r);
  const real = r.pick(STATUSES);
  const outs = outputsFromCells(r, cells);
  if (r.bool(0.1)) delete (outs as Record<string, unknown>)[r.pick(["plan", "gate", "fix", "reviewVerdict"])];
  const st = deriveStateFromOutputs("run", real === "-" ? undefined : real, outs);
  const src = st.output === undefined ? "none" : String((st.output as { tag?: unknown }).tag);
  // A dropped table changes the cells the deriver saw; re-read them from `outs`.
  const seen = cellsFromOutputs(outs);
  return {
    line: ["D", real, seen].join("\t"),
    expected: [st.status, st.phase, st.pendingGate ?? "-", String(st.needsResume), String(st.iteration), String(st.lgtm), src].join("\t"),
  };
}

/** The abstraction function: persisted rows -> the cells of the Lean model. */
export function cellsFromOutputs(outs: Record<string, Row[] | undefined>): string {
  const has = (table: string, nodeId: string): Row | undefined => outs[table]?.find((row) => row.nodeId === nodeId);
  const gate = (nodeId: string): string => {
    const row = has("gate", nodeId);
    return row === undefined ? "u" : row.approved === true ? "a" : "d";
  };
  let cells = (has("plan", "plan-synth") ? "1" : "0") + gate("plan-gate");
  cells += (has("implementation", "impl-synth") ? "1" : "0") + gate("impl-gate");
  for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++) {
    const review = has("reviewVerdict", `review-${k}-synth`);
    cells += review === undefined ? "n" : review.lgtm === true ? "t" : "f";
    cells += gate(`review-${k}-gate`);
    cells += has("fix", `fix-${k}-synth`) ? "1" : "0";
    cells += gate(`fix-${k}-gate`);
  }
  return cells;
}

// --- Routing ---------------------------------------------------------------

const KEYWORDS = [
  "claude-code",
  "codex",
  "gemini",
  "kimi",
  "antigravity",
  "anthropic",
  "openai",
  "openrouter",
  "openai-compatible",
  "compat",
];
const SUBSCRIPTIONS = ["claude-code", "codex", "gemini", "kimi", "antigravity"];
const PROTO_KEYS = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__", "isPrototypeOf"];
const ALPHABET = "abcxyz019-_/.#: Zé日".split("");

function randomText(r: Rng, max: number): string {
  let out = "";
  const n = r.int(max + 1);
  for (let i = 0; i < n; i++) out += r.pick(ALPHABET);
  return out;
}

function mutate(r: Rng, word: string): string {
  if (word.length === 0) return r.pick(ALPHABET);
  const i = r.int(word.length);
  switch (r.int(4)) {
    case 0:
      return word.slice(0, i) + word.slice(i + 1);
    case 1:
      return word.slice(0, i) + r.pick(ALPHABET) + word.slice(i);
    case 2:
      return word.toUpperCase();
    default:
      return ` ${word}`;
  }
}

export type RouteHomes = { full: string; empty: string; labels: string[]; cleanup(): void };

/** Two throwaway registries: one with an account per subscription provider, one empty. */
export function makeRouteHomes(): RouteHomes {
  const root = mkdtempSync(join(tmpdir(), "sf-diff-route-"));
  const full = join(root, "full");
  const empty = join(root, "empty");
  mkdirSync(full, { recursive: true });
  mkdirSync(empty, { recursive: true });
  const accounts = SUBSCRIPTIONS.map((provider) => ({
    label: `acct-${provider}`,
    provider,
    configDir: join(full, `.${provider}`),
  }));
  writeFileSync(accountsFilePath({ SMITHERS_HOME: full }), JSON.stringify({ version: 1, accounts }));
  writeFileSync(accountsFilePath({ SMITHERS_HOME: empty }), JSON.stringify({ version: 1, accounts: [] }));
  return {
    full,
    empty,
    labels: accounts.map((a) => a.label),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function randomSpec(r: Rng, homes: RouteHomes): string {
  const head = (): string => {
    switch (r.int(7)) {
      case 0:
      case 1:
        return r.pick(KEYWORDS);
      case 2:
        return r.pick(homes.labels);
      case 3:
        return r.pick(PROTO_KEYS);
      case 4:
        return mutate(r, r.pick(KEYWORDS));
      case 5:
        return "";
      default:
        return randomText(r, 6);
    }
  };
  const h = head();
  if (r.bool(0.35)) return h;
  return `${h}:${r.bool(0.2) ? "" : randomText(r, 8)}`;
}

/** Collapse the Lean route to what is observable from outside `resolveAgent`. */
export function observableRoute(route: string): string {
  switch (route) {
    case "account":
    case "subscriptionAccount":
    case "subscriptionCli":
      return "harness";
    case "openai":
    case "openrouter":
    case "compat":
      return "openai-sdk";
    default:
      return route;
  }
}

const HARNESS_CLASSES = new Set(["ClaudeCodeAgent", "CodexAgent", "GeminiAgent", "KimiAgent", "AntigravityAgent"]);

function observeResolve(spec: string, env: NodeJS.ProcessEnv): string {
  try {
    const agent = resolveAgent(spec, env);
    const name = (agent as object).constructor.name;
    if (typeof (agent as { generate?: unknown }).generate !== "function") return `not-an-agent:${name}`;
    if (HARNESS_CLASSES.has(name)) return "harness";
    if (name === "AnthropicAgent") return "anthropic";
    if (name === "OpenAIAgent") return "openai-sdk";
    return `class:${name}`;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.startsWith("Unknown model")) return "unknown";
    if (/needs a model/.test(message)) return "needModel";
    if (/needs a base URL/.test(message)) return "needBaseUrl";
    return `error:${message}`;
  }
}

export function routeVector(r: Rng, homes: RouteHomes): Vector {
  const spec = randomSpec(r, homes);
  const full = r.bool(0.6);
  const baseUrl = r.bool();
  const env: NodeJS.ProcessEnv = { SMITHERS_HOME: full ? homes.full : homes.empty };
  if (baseUrl) env[r.bool() ? "OPENAI_BASE_URL" : "OPENAI_API_BASE"] = "http://127.0.0.1:1/v1";
  const n = resolveModelSpec(spec);
  // Registry facts come from the accounts package, not from the code under test.
  const accountExists = typeof n.account === "string" && n.account !== "" && getAccount(n.account, env) !== undefined;
  const provider = typeof n.provider === "string" ? `P${n.provider}` : n.provider === undefined ? "-" : `P!${typeof n.provider}`;
  return {
    line: ["R", accountExists ? "1" : "0", full ? "1" : "0", baseUrl ? "1" : "0", spec].join("\t"),
    expected: [
      n.id,
      n.account === undefined ? "-" : `A${n.account}`,
      provider,
      n.model === undefined ? "-" : `M${n.model}`,
      observeResolve(spec, env),
    ].join("\t"),
  };
}

/** Rewrite the oracle's route column to its observable form before comparing. */
export function normalizeRouteAnswer(answer: string): string {
  const parts = answer.split("\t");
  if (parts.length === 5) parts[4] = observableRoute(parts[4]!);
  return parts.join("\t");
}

// --- Panel ids ---------------------------------------------------------------

const ID_POOL = ["a", "b", "a#2", "a#3", "a#2#2", "a#2#3", "b#2", "", "#2", "codex", "codex#2"];

export function idsVector(r: Rng): Vector {
  const bases: string[] = [];
  const n = r.int(10);
  for (let i = 0; i < n; i++) bases.push(r.pick(ID_POOL));
  const ids = assignPanelIds(bases);
  return { line: ["I", String(n), ...bases].join("\t"), expected: ["ok", ...ids].join("\t") };
}

// --- Default panel / judge -------------------------------------------------

const ACCOUNT_CODES: Record<string, string> = {
  c: "claude-code",
  x: "codex",
  g: "gemini",
  a: "antigravity",
  k: "kimi",
  A: "anthropic-api",
  O: "openai-api",
  G: "gemini-api",
};

export type DefaultsHomes = { next(): string; cleanup(): void };

export function makeDefaultsHomes(): DefaultsHomes {
  const root = mkdtempSync(join(tmpdir(), "sf-diff-defaults-"));
  let i = 0;
  return {
    next: () => {
      const home = join(root, `h${i++}`);
      mkdirSync(home, { recursive: true });
      return home;
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function defaultsVector(r: Rng, homes: DefaultsHomes): Vector {
  const codes: string[] = [];
  const n = r.int(10);
  // Bias toward API-only and mixed registries, the cases the fallback rules are about.
  const pool = r.bool(0.3) ? ["A", "O", "G"] : Object.keys(ACCOUNT_CODES);
  for (let i = 0; i < n; i++) codes.push(r.pick(pool));
  const home = homes.next();
  const env: NodeJS.ProcessEnv = { SMITHERS_HOME: home };
  const accounts = codes.map((code, i) => {
    const provider = ACCOUNT_CODES[code]!;
    return provider.endsWith("-api")
      ? { label: `a${i}`, provider, apiKey: "placeholder" }
      : { label: `a${i}`, provider, configDir: join(home, `.cfg${i}`) };
  });
  writeFileSync(accountsFilePath(env), JSON.stringify({ version: 1, accounts }));
  const index = (label: string): string => label.slice(1);
  const attempt = (f: () => string): string => {
    try {
      return f();
    } catch (e) {
      if (e instanceof NoModelsError) return "none";
      throw e;
    }
  };
  const panel = attempt(() => defaultPanel(env).map(index).join(","));
  const judge = attempt(() => index(defaultJudge(env)));
  return { line: ["P", codes.join("")].join("\t"), expected: [panel, judge].join("\t") };
}
