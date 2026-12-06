/**
 * Independent reference implementations for the benchmark parity gate.
 *
 * Each is written from the specification, not from the production code, and
 * favors obviousness over speed. `bench/run.ts` refuses to report a timing for
 * a function whose production answer differs from its reference on ANY corpus
 * input (zero tolerance).
 */

export type RefState = {
  status: string;
  phase: string;
  pendingGate: string | null;
  needsResume: boolean;
  iteration: number;
  lgtm: boolean | null;
  src: string;
};

/**
 * `deriveStateFromOutputs` over the cell abstraction of `verify/diff/vectors.ts`
 * (`cellsFromOutputs`): a transliteration of the Lean model
 * `verify/lean/FusionsVerify/Phase.lean`.
 */
export function referenceDerive(real: string | undefined, cells: string, maxIterations: number): RefState {
  type Core = { phase: string; gate: string | null; iteration: number; lgtm: boolean | null; src: string };
  const core = (): Core => {
    if (cells[0] !== "1") return { phase: "plan", gate: null, iteration: 0, lgtm: null, src: "none" };
    if (cells[1] === "u") return { phase: "plan", gate: "plan-gate", iteration: 0, lgtm: null, src: "plan" };
    if (cells[1] === "d") return { phase: "stopped", gate: null, iteration: 0, lgtm: null, src: "plan" };
    if (cells[2] !== "1") return { phase: "implement", gate: null, iteration: 0, lgtm: null, src: "plan" };
    if (cells[3] === "u") return { phase: "implement", gate: "impl-gate", iteration: 0, lgtm: null, src: "impl" };
    if (cells[3] === "d") return { phase: "stopped", gate: null, iteration: 0, lgtm: null, src: "impl" };
    for (let k = 0; k < maxIterations; k++) {
      const [review, reviewGate, fix, fixGate] = cells.slice(4 + 4 * k, 8 + 4 * k);
      if (review === "n") return { phase: "review", gate: null, iteration: k, lgtm: null, src: k === 0 ? "impl" : `fix-${k - 1}` };
      const lgtm = review === "t";
      if (reviewGate === "u") return { phase: "review", gate: `review-${k}-gate`, iteration: k, lgtm, src: `review-${k}` };
      if (reviewGate === "d") return { phase: "stopped", gate: null, iteration: k, lgtm, src: `review-${k}` };
      if (lgtm) return { phase: "done", gate: null, iteration: k, lgtm: true, src: `review-${k}` };
      if (fix !== "1") return { phase: "fix", gate: null, iteration: k, lgtm: false, src: `review-${k}` };
      if (fixGate === "u") return { phase: "fix", gate: `fix-${k}-gate`, iteration: k, lgtm: false, src: `fix-${k}` };
      if (fixGate === "d") return { phase: "stopped", gate: null, iteration: k, lgtm: false, src: `fix-${k}` };
    }
    return { phase: "exhausted", gate: null, iteration: maxIterations, lgtm: false, src: maxIterations === 0 ? "none" : `fix-${maxIterations - 1}` };
  };
  const c = core();
  const terminal = c.phase === "done" || c.phase === "stopped" || c.phase === "exhausted";
  const needs = c.gate === null && !terminal;
  const dead = needs && (real === "finished" || real === "failed" || real === "cancelled");
  let status: string;
  if (dead) status = "failed";
  else if (real === "failed" || real === "cancelled") status = real;
  else if (c.phase === "done" || c.phase === "exhausted") status = "finished";
  else if (c.phase === "stopped") status = real ?? "finished";
  else if (c.gate !== null) status = "waiting-approval";
  else status = real === "finished" ? "finished" : "running";
  return { status, phase: c.phase, pendingGate: c.gate, needsResume: dead ? false : needs, iteration: c.iteration, lgtm: c.lgtm, src: c.src };
}

const KEYWORDS = new Map<string, string>([
  ["claude-code", "claude-code"],
  ["codex", "codex"],
  ["gemini", "gemini"],
  ["kimi", "kimi"],
  ["antigravity", "antigravity"],
  ["anthropic", "anthropic"],
  ["openai", "openai"],
  ["openrouter", "openrouter"],
  ["openai-compatible", "openai-compatible"],
  ["compat", "openai-compatible"],
]);

/** `resolveModelSpec` for a string spec, via one regular expression. */
export function referenceParseSpec(spec: string): { id: string; account?: string; provider?: string; model?: string } {
  const m = /^([^:]*):([\s\S]*)$/.exec(spec);
  const head = m ? m[1]! : spec;
  const provider = KEYWORDS.get(head);
  const out: { id: string; account?: string; provider?: string; model?: string } = { id: spec };
  if (provider !== undefined) out.provider = provider;
  else out.account = head;
  if (m) out.model = m[2]!;
  return out;
}

/** `assignPanelIds` with linear scans instead of a set. */
export function referenceAssignIds(bases: readonly string[]): string[] {
  const out: string[] = [];
  for (const base of bases) {
    let id = base;
    let n = 1;
    while (out.includes(id)) {
      n += 1;
      id = `${base}#${n}`;
    }
    out.push(id);
  }
  return out;
}

/** `tableNameFor`, one character at a time. */
export function referenceTableName(key: string): string {
  const isUpper = (c: string | undefined): boolean => c !== undefined && c >= "A" && c <= "Z";
  const isLower = (c: string | undefined): boolean => c !== undefined && c >= "a" && c <= "z";
  const isDigit = (c: string | undefined): boolean => c !== undefined && c >= "0" && c <= "9";
  // Pass 1: `aB` / `0B` -> `a_B` / `0_B`.
  let pass1 = "";
  for (let i = 0; i < key.length; i++) {
    pass1 += key[i];
    if ((isLower(key[i]) || isDigit(key[i])) && isUpper(key[i + 1])) pass1 += "_";
  }
  // Pass 2: an uppercase run followed by `Xy` splits before the `X` (`HTTPServer` -> `HTTP_Server`).
  let pass2 = "";
  for (let i = 0; i < pass1.length; i++) {
    pass2 += pass1[i];
    if (isUpper(pass1[i]) && isUpper(pass1[i + 1]) && isLower(pass1[i + 2])) pass2 += "_";
  }
  return pass2.toLowerCase();
}
