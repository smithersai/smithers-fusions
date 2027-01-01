/**
 * Evidence-bound review: a verdict computed by executing the panel's checks
 * against the code the user actually has, instead of by asking a model whether
 * a prose summary of the change sounds right.
 *
 * Isolation here means "does not touch the user's files": checks run on copies,
 * in their own process group, with a scrubbed environment and a deadline. It is
 * NOT a security sandbox.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Check = { id: string; author: string; claim: string; code: string };
export type RunResult = { status: "pass" | "fail" | "vacuous" | "timeout" | "crash"; message: string };
export type CheckClass =
  | "proof" // failed before the change, passes on the tree: evidence the task was done
  | "guard" // passed before, still passes: nothing regressed, no evidence of the task
  | "regression" // passed before, fails now
  | "unmet" // failed before, still fails: change missing or wrong, or the check is wrong
  | "flaky" // disagrees with itself on the same bytes
  | "invalid"; // does not parse, or completes without asserting anything
export type Outcome = { check: Check; class: CheckClass; base: RunResult | null; tree: RunResult; waived: boolean };
export type Verdict = {
  state: "proven" | "rejected" | "unproven";
  lgtm: boolean;
  proofs: number;
  proofAuthors: number;
  blocking: Outcome[];
};
export type Receipt = {
  version: 1;
  task: string;
  baseHash: string;
  treeHash: string;
  minAuthors: number;
  verdict: Verdict["state"];
  outcomes: Outcome[];
  concerns: { author: string; text: string }[];
};
export type ReviewOptions = {
  /** Snapshot of the code before the change. */
  baseDir: string;
  /** The user's working tree. Only ever read. */
  treeDir: string;
  /** Scratch directory for the copies. */
  scratchDir: string;
  /** Distinct panelists that must each contribute a proof. */
  minAuthors: number;
  /** Runs of each check on the tree; any disagreement is `flaky`. */
  repeats?: number;
  timeoutMs?: number;
  concurrency?: number;
  /** Check ids a human has decided to ignore. Recorded in the receipt. */
  waived?: readonly string[];
};

const SKIP = new Set([".git", ".jj", "node_modules", ".smithers-fusions"]);
const CHECK_DIR = ".evidence";
const CHILD = fileURLToPath(new URL("./child.ts", import.meta.url));
const sha = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

export const checkId = (code: string): string => sha(code).slice(0, 12);

/** Content hash of every tracked path. Independent of mtime and location. */
export function hashTree(root: string): string {
  const h = createHash("sha256");
  const walk = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (SKIP.has(e.name) || e.name === CHECK_DIR) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isFile()) h.update(`${JSON.stringify(relative(root, path))} ${sha(readFileSync(path))}\n`);
    }
  };
  walk(root);
  return h.digest("hex");
}

/** Copy a tree, leaving out VCS data. Dependencies are linked, not copied. */
export function snapshot(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  cpSync(from, to, {
    recursive: true,
    filter: (src) => !relative(from, src).split(sep).some((part) => SKIP.has(part) || part === CHECK_DIR),
  });
  const deps = join(from, "node_modules");
  if (existsSync(deps) && lstatSync(deps).isDirectory()) symlinkSync(deps, join(to, "node_modules"), "dir");
}

function parses(code: string): boolean {
  try {
    new Bun.Transpiler({ loader: "ts" }).transformSync(code);
    return true;
  } catch {
    return false;
  }
}

export function runCheck(copyDir: string, check: Check, timeoutMs: number): Promise<RunResult> {
  const dir = join(copyDir, CHECK_DIR);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${check.id}.ts`);
  if (!existsSync(file)) {
    const tmp = `${file}.${randomUUID()}`;
    writeFileSync(tmp, check.code);
    renameSync(tmp, file);
  }
  const token = randomUUID();
  return new Promise((resolve) => {
    // Own process group, so a deadline also stops anything the check started.
    const child = spawn(process.execPath, [CHILD, file, token], {
      cwd: copyDir,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: process.env.PATH ?? "", HOME: copyDir, TMPDIR: dir },
    });
    const stop = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    };
    let out = "";
    let settled = false;
    const finish = (r: RunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ status: "timeout", message: `no result within ${timeoutMs} ms` }), timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      // Keep the tail only: a chatty check must not exhaust memory.
      out = (out + d.toString()).slice(-65_536);
    });
    child.on("error", (e) => finish({ status: "crash", message: e.message }));
    child.on("close", (exitCode) => {
      const line = out.split("\n").find((l) => l.startsWith(`${token} `));
      if (!line) return finish({ status: "crash", message: `exited (${exitCode}) before the check completed` });
      const r = JSON.parse(line.slice(token.length + 1)) as { status: "pass" | "fail"; assertions: number; message: string };
      if (r.status === "pass" && r.assertions === 0) return finish({ status: "vacuous", message: "completed without asserting anything" });
      finish({ status: r.status, message: r.message });
    });
  });
}

async function pool<T, R>(items: readonly T[], width: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return out;
}

export function classify(base: RunResult, runs: readonly RunResult[]): CheckClass {
  if (runs.some((r) => (r.status === "pass") !== (runs[0]!.status === "pass"))) return "flaky";
  if (runs[0]!.status === "vacuous") return "invalid";
  const before = base.status === "pass";
  const after = runs[0]!.status === "pass";
  if (after) return before ? "guard" : base.status === "vacuous" ? "invalid" : "proof";
  return before ? "regression" : "unmet";
}

/** Pure: the verdict is a function of recorded outcomes, so it can be re-derived. */
export function decide(outcomes: readonly Outcome[], minAuthors: number): Verdict {
  const live = outcomes.filter((o) => !o.waived);
  const blocking = live.filter((o) => o.class === "regression" || o.class === "unmet" || o.class === "flaky");
  const proofs = live.filter((o) => o.class === "proof");
  const proofAuthors = new Set(proofs.map((o) => o.check.author)).size;
  const state = blocking.length > 0 ? "rejected" : proofs.length > 0 && proofAuthors >= minAuthors ? "proven" : "unproven";
  return { state, lgtm: state === "proven", proofs: proofs.length, proofAuthors, blocking };
}

/**
 * Execute checks on a shared copy; if any of them wrote to it, the results may
 * depend on each other, so run them all again on private copies.
 */
async function execute(
  from: string,
  hash: string,
  scratch: string,
  checks: readonly Check[],
  repeats: number,
  opts: { timeoutMs: number; concurrency: number },
): Promise<RunResult[][]> {
  const jobs = checks.flatMap((check, i) => Array.from({ length: repeats }, () => ({ check, i })));
  const collect = (results: RunResult[]): RunResult[][] => {
    const grouped: RunResult[][] = checks.map(() => []);
    jobs.forEach((j, n) => grouped[j.i]!.push(results[n]!));
    return grouped;
  };
  const shared = join(scratch, randomUUID());
  snapshot(from, shared);
  // The tree can be edited while a review runs. Hash the copy that is executed,
  // so the receipt never names bytes that were not tested.
  if (hashTree(shared) !== hash) throw new Error("the tree changed while it was being reviewed; run the review again");
  const results = await pool(jobs, opts.concurrency, (j) => runCheck(shared, j.check, opts.timeoutMs));
  if (hashTree(shared) === hash) return collect(results);
  return collect(
    await pool(jobs, opts.concurrency, async (j) => {
      const own = join(scratch, randomUUID());
      snapshot(from, own);
      return runCheck(own, j.check, opts.timeoutMs);
    }),
  );
}

function resolveOptions(opts: Pick<ReviewOptions, "repeats" | "timeoutMs" | "concurrency">) {
  return { repeats: opts.repeats ?? 3, run: { timeoutMs: opts.timeoutMs ?? 10_000, concurrency: opts.concurrency ?? 4 } };
}

/** Identical check text from two panelists is run once but credits both. */
function uniqueByCode(checks: readonly Check[]): Check[] {
  return [...new Map(checks.map((c) => [c.id, c])).values()];
}

export async function reviewTree(
  task: string,
  checks: readonly Check[],
  concerns: Receipt["concerns"],
  opts: ReviewOptions,
): Promise<{ verdict: Verdict; receipt: Receipt }> {
  const { repeats, run } = resolveOptions(opts);
  const waived = new Set(opts.waived ?? []);
  const baseHash = hashTree(opts.baseDir);
  const treeHash = hashTree(opts.treeDir);
  const runnable = uniqueByCode(checks).filter((c) => parses(c.code));
  const onBase = await execute(opts.baseDir, baseHash, opts.scratchDir, runnable, 1, run);
  const onTree = await execute(opts.treeDir, treeHash, opts.scratchDir, runnable, repeats, run);
  const slot = new Map(runnable.map((c, i) => [c.id, i]));
  const outcomes = checks.map((check): Outcome => {
    const i = slot.get(check.id);
    const isWaived = waived.has(check.id);
    if (i === undefined) {
      return { check, class: "invalid", base: null, tree: { status: "crash", message: "check does not parse" }, waived: isWaived };
    }
    const runs = onTree[i]!;
    const shown = runs.find((r) => r.status !== "pass") ?? runs[0]!;
    return { check, class: classify(onBase[i]![0]!, runs), base: onBase[i]![0]!, tree: shown, waived: isWaived };
  });
  const verdict = decide(outcomes, opts.minAuthors);
  return {
    verdict,
    receipt: { version: 1, task, baseHash, treeHash, minAuthors: opts.minAuthors, verdict: verdict.state, outcomes, concerns },
  };
}

export type Recheck = { state: "holds" | "broken" | "never-proven"; sameTree: boolean; broken: Outcome[] };

/** Re-establish an old verdict on today's tree. Makes no model call. */
export async function recheck(
  receipt: Receipt,
  treeDir: string,
  scratchDir: string,
  opts: Pick<ReviewOptions, "repeats" | "timeoutMs" | "concurrency"> = {},
): Promise<Recheck> {
  if (!decide(receipt.outcomes, receipt.minAuthors).lgtm) return { state: "never-proven", sameTree: false, broken: [] };
  const treeHash = hashTree(treeDir);
  if (treeHash === receipt.treeHash) return { state: "holds", sameTree: true, broken: [] };
  const { repeats, run } = resolveOptions(opts);
  const live = receipt.outcomes.filter((o) => !o.waived && (o.class === "proof" || o.class === "guard"));
  const checks = uniqueByCode(live.map((o) => o.check));
  const runs = await execute(treeDir, treeHash, scratchDir, checks, repeats, run);
  const failed = new Map(checks.map((c, i) => [c.id, runs[i]!.find((r) => r.status !== "pass")] as const));
  const broken = live.flatMap((o) => {
    const tree = failed.get(o.check.id);
    return tree ? [{ ...o, class: "regression" as const, tree }] : [];
  });
  return { state: broken.length > 0 ? "broken" : "holds", sameTree: false, broken };
}
