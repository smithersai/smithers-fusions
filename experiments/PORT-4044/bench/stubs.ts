/**
 * Deterministic local stand-ins for models. No network, no model. The panel's
 * checks were written from task.txt before any mutant was generated or run.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentFor } from "../../../src/pipeline";
import type { AgentLike } from "../../../src/types";

export type StubPanel = { claim: string; code: string }[][];
export const TASKS = ["limiter", "idempotency", "duration", "cursor"] as const;
export type Task = (typeof TASKS)[number];
const corpus = (task: Task, file: string): string => join(import.meta.dir, "../corpus", task, file);
export const readCorpus = (task: Task, file: string): string => readFileSync(corpus(task, file), "utf8");
export const loadPanel = async (task: Task): Promise<StubPanel> => (await import(corpus(task, "panel.ts"))).default as StubPanel;

export const workDir = (label: string): string => mkdtempSync(join(tmpdir(), `port-4044-${label}-`));

export function writeTree(dir: string, task: Task, target: string): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/target.ts"), target);
  writeFileSync(join(dir, "package.json"), '{"type":"module"}\n');
  cpSync(corpus(task, "suite.ts"), join(dir, "suite.ts"));
  return dir;
}

export type Call = { role: string; id: string; prompt: string; at: number };
export type StubOptions = {
  panel?: StubPanel;
  delayMs?: number;
  /** Panelist ids whose calls fail. */
  dead?: readonly string[];
  /** What the opinion-based reviewer concludes. */
  opinion?: boolean;
};

/** Panelist ids are "p0", "p1", ... and index into the stub panel. */
export function stubAgents(calls: Call[], o: StubOptions = {}): AgentFor {
  return (id, role): AgentLike => {
    const agent: AgentLike & { supportsNativeStructuredOutput: true } = {
      supportsNativeStructuredOutput: true,
      async generate(args?: unknown) {
        const { prompt, outputSchema } = args as { prompt: string; outputSchema: { safeParse(v: unknown): { success: boolean } } };
        calls.push({ role, id, prompt, at: performance.now() });
        if (o.delayMs) await Bun.sleep(o.delayMs);
        if (o.dead?.includes(id)) throw new Error(`stub ${id} is down`);
        const checks = o.panel?.[Number(id.slice(1))] ?? [];
        const lgtm = o.opinion ?? true;
        const candidates = [
          { steps: [{ title: "Change src/target.ts", detail: "Follow the task." }], risks: [], files: ["src/target.ts"] },
          { summary: "Implemented the task in src/target.ts.", changes: [{ file: "src/target.ts", description: "Implements every requirement in the task." }] },
          { lgtm, summary: "The described change covers the task.", issues: lgtm ? [] : [{ severity: "high", description: "Not convinced." }] },
          { model: id, answer: prompt.includes('{"checks":[') ? JSON.stringify({ checks, concerns: [] }) : "The described change covers the task." },
          { consensus: ["complete"], contradictions: [], uniqueInsights: [], blindSpots: [], recommendation: "approve", confidence: "high" },
        ];
        const output = candidates.find((c) => outputSchema.safeParse(c).success);
        if (!output) throw new Error("stub has no answer for this schema");
        return { output };
      },
    };
    return agent;
  };
}
