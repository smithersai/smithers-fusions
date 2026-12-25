/**
 * Plugs both alternatives into the UNMODIFIED SmithersFusionsEngine through its
 * public `agentFor` option. Every phase except review passes straight through.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeCoerce } from "../../../src/coerce";
import type { AgentFor } from "../../../src/pipeline";
import { panelResponse, type Judgment, type ReviewVerdict } from "../../../src/schemas";
import type { AgentLike } from "../../../src/types";
import { checkId, reviewTree, type Check, type Receipt, type ReviewOptions, type Verdict } from "./evidence";

// First line of src/prompts/review.ts, as each role's prompt embeds it.
const REVIEW = "Question: Review the changes below against the task and plan.\n";
const PANEL_MARK = "\nPanel responses:\n";
const TAG = "Answer: EVIDENCE1 ";

const promptOf = (args: unknown): string => {
  const p = (args as { prompt?: unknown } | undefined)?.prompt;
  return typeof p === "string" ? p : "";
};
const isReview = (args: unknown): boolean => {
  const at = promptOf(args).indexOf("Question: ");
  return at >= 0 && promptOf(args).startsWith(REVIEW, at);
};

/** Override `generate` and leave every other property of the agent visible. */
function withGenerate(agent: AgentLike, generate: (args?: unknown) => Promise<unknown>): AgentLike {
  return new Proxy(agent, {
    get: (target, prop, receiver) => (prop === "generate" ? generate : Reflect.get(target, prop, receiver)),
  });
}

export function treeDiff(baseDir: string, treeDir: string): string {
  const r = spawnSync("diff", ["-ruN", "-x", "node_modules", "-x", ".git", "-x", ".jj", "-x", ".smithers-fusions", baseDir, treeDir], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  if (r.error || (r.status !== 0 && r.status !== 1)) throw new Error(`diff failed: ${r.error?.message ?? r.stderr}`);
  return r.stdout.replaceAll(baseDir, "a").replaceAll(treeDir, "b");
}

/** Best improvement on the current stack: show reviewers the real diff. */
export function diffAgentFor(inner: AgentFor, dirs: { baseDir: string; treeDir: string }): AgentFor {
  return (id, role) => {
    const agent = inner(id, role);
    return withGenerate(agent, async (args) => {
      if (!isReview(args)) return agent.generate(args);
      const diff = treeDiff(dirs.baseDir, dirs.treeDir);
      return agent.generate({ ...(args as object), prompt: `${promptOf(args)}\n\nActual diff of the working tree:\n${diff || "(no changes)"}` });
    });
  };
}

export const CHECK_CONTRACT = [
  "Do not vote. Put executable evidence in the answer field: a JSON object",
  '{"checks":[{"claim":"what must be true","code":"TypeScript module"}],"concerns":["anything you cannot test"]}.',
  "Each check is run by itself on the code before and after the change.",
  'It imports project files relative to the project root as "../<path>" and exports',
  "default async (t) => {...} using t.ok(value, message), t.equal(actual, expected, message), await t.throws(fn, message).",
  "Derive every expectation from the task, not from the diff. Inject clocks; never sleep or use the network.",
].join("\n");

type PanelEvidence = { checks: { claim: string; code: string }[]; concerns: string[] };

/** A panelist that ignores the contract contributes a concern, never a proof. */
export function parsePanelAnswer(answer: string): PanelEvidence {
  try {
    const raw = JSON.parse(answer) as { checks?: unknown; concerns?: unknown };
    if (Array.isArray(raw.checks)) {
      const checks = raw.checks.filter(
        (c): c is { claim: string; code: string } =>
          c !== null && typeof c === "object" && typeof c.claim === "string" && typeof c.code === "string",
      );
      const concerns = Array.isArray(raw.concerns) ? raw.concerns.filter((c): c is string => typeof c === "string") : [];
      return { checks: checks.map(({ claim, code }) => ({ claim, code })), concerns };
    }
  } catch {
    // Not JSON: fall through.
  }
  return { checks: [], concerns: [answer] };
}

/**
 * Evidence travels inside the durable panelResponse rows, so a resumed run sees
 * the same checks. Each answer is one JSON line, so text a panelist wrote cannot
 * open a second answer, and only text after the LAST marker is read.
 */
export function evidenceFromPrompt(prompt: string): { checks: Check[]; concerns: Receipt["concerns"] } {
  const lines = prompt.slice(prompt.lastIndexOf(PANEL_MARK) + PANEL_MARK.length).split("\n");
  const checks: Check[] = [];
  const concerns: Receipt["concerns"] = [];
  lines.forEach((line, i) => {
    if (!line.startsWith(TAG)) return;
    const author = lines[i - 1]!.replace(/^\d+\. Model: /, "");
    const e = JSON.parse(line.slice(TAG.length)) as PanelEvidence;
    for (const c of e.checks) checks.push({ id: checkId(c.code), author, ...c });
    for (const text of e.concerns) concerns.push({ author, text });
  });
  return { checks, concerns };
}

export function toReviewVerdict(v: Verdict, r: Receipt, receiptPath: string): ReviewVerdict {
  const issues: ReviewVerdict["issues"] = v.blocking.map((o) => ({
    severity: o.class === "regression" ? "critical" : o.class === "unmet" ? "high" : "medium",
    description: `[${o.class}] ${o.check.claim} (check ${o.check.id} by ${o.check.author}): ${o.tree.message}`,
  }));
  if (v.state === "unproven") {
    issues.push({ severity: "high", description: `No executable proof from ${r.minAuthors} panelist(s) that the task was done.` });
  }
  for (const c of r.concerns) issues.push({ severity: "low", description: `[unproven concern by ${c.author}] ${c.text}` });
  return {
    lgtm: v.lgtm,
    summary: `${v.state}: ${v.proofs} proof(s) from ${v.proofAuthors} panelist(s) on tree ${r.treeHash.slice(0, 12)}. Receipt: ${receiptPath}`,
    issues,
  };
}

const LOCAL_JUDGMENT: Judgment = {
  consensus: [],
  contradictions: [],
  uniqueInsights: [],
  blindSpots: [],
  recommendation: "The verdict is computed by executing the panel's checks.",
  confidence: "high",
};

/** The alternative: panelists supply checks, and the machine decides. */
export function evidenceAgentFor(inner: AgentFor, opts: Omit<ReviewOptions, "minAuthors"> & { minAuthors?: number }): AgentFor {
  return (id, role) => {
    const agent = inner(id, role);
    if (role === "judge") {
      return withGenerate(agent, async (args) => (isReview(args) ? { output: LOCAL_JUDGMENT } : agent.generate(args)));
    }
    if (role === "synthesizer") {
      return withGenerate(agent, async (args) => {
        if (!isReview(args)) return agent.generate(args);
        const { checks, concerns } = evidenceFromPrompt(promptOf(args));
        const { verdict, receipt } = await reviewTree(promptOf(args).split(PANEL_MARK)[0]!, checks, concerns, { minAuthors: 2, ...opts });
        const dir = join(opts.scratchDir, "receipts");
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `${receipt.treeHash.slice(0, 16)}.json`);
        writeFileSync(path, JSON.stringify(receipt, null, 2));
        return { output: toReviewVerdict(verdict, receipt, path) };
      });
    }
    return withGenerate(agent, async (args) => {
      if (!isReview(args)) return agent.generate(args);
      const diff = treeDiff(opts.baseDir, opts.treeDir);
      const result = await agent.generate({
        ...(args as object),
        prompt: `${promptOf(args)}\n\nActual diff of the working tree:\n${diff || "(no changes)"}\n\n${CHECK_CONTRACT}`,
      });
      const r = result as { output?: unknown; _output?: unknown };
      const row = safeCoerce(panelResponse, r._output ?? r.output);
      // Unusable output: hand it back so the engine's own retry rules apply.
      if (!row) return result;
      // The author is who was asked, not who the model says it is: proof counts
      // are per distinct panelist.
      return { output: { ...row, model: id, answer: `EVIDENCE1 ${JSON.stringify(parsePanelAnswer(row.answer))}` } };
    });
  };
}
