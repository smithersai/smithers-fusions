import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Cli, z } from "incur";
import pkg from "../package.json" with { type: "json" };
import { defaultJudge, defaultPanel } from "./agents";
import { isTerminalPhase, SmithersFusionsEngine, type EngineState } from "./engine";
import { FusionError } from "./errors";
import { runFusion, type FuseResult } from "./fusion";
import { judgment, panelResponse } from "./schemas";
import type { FusionConfig } from "./types";

export type CliDeps = {
  engine: SmithersFusionsEngine;
  fuseRaw: (config: FusionConfig & { prompt: string }) => Promise<FuseResult>;
};

const looseOutput = z.unknown();

// NOTE: the call-to-action (`cta`) is NOT part of the output *data* schema — it
// is supplied via incur's `meta` argument to `c.ok`/`c.error` and injected into
// the serialized payload at format time. Declaring it here too was dead schema.
const baseCommandOutput = {
  session: z.string(),
  phase: z.string(),
};

export function createCli(deps?: Partial<CliDeps>) {
  const engine = deps?.engine ?? new SmithersFusionsEngine();
  const fuseRaw = deps?.fuseRaw ?? runFusion;

  const cli = Cli.create("smithers-fusions", {
    version: pkg.version,
    description: "Run local model fusions and advance the durable plan-implement-review-fix loop.",
    // List the nine commands as MCP tools. incur's default hides them behind four search-and-call tools.
    mcp: { tools: { discovery: "direct" } },
    sync: {
      // `skills add` generates one skill per command. The hand-written skill
      // (when to fuse, the loop, the operating rules) ships beside them from
      // skills/. This module runs from src/ or dist/, one level below the root.
      cwd: resolve(import.meta.dirname, ".."),
      include: ["skills/*"],
      suggestions: ["plan a change with a fusion", "review my branch with a fusion"],
    },
  });

  cli.command("plan", {
    description: "Plan a change with a fusion (starts a durable run).",
    args: z.object({ task: z.string().describe("Task to run through the coding loop") }),
    options: z.object({
      panel: z
        .string()
        .optional()
        .describe(
          "Comma-separated models: account labels, subscription providers (claude-code, codex, gemini), or openrouter:<vendor/model> / compat:<model>. Defaults to your registered subscriptions.",
        ),
      judge: z.string().optional().describe("Judge model (same id forms as --panel)"),
      session: z.string().optional().describe("Optional run id to use"),
    }),
    output: z.object({ ...baseCommandOutput, plan: looseOutput }),
    examples: [{ args: { task: "add rate limiting" }, description: "Plan a change and start a run" }],
    async run(c) {
      let panel: string[];
      let judge: string;
      try {
        panel = splitList(c.options.panel) ?? defaultPanel();
        judge = blankToUndefined(c.options.judge) ?? defaultJudge();
      } catch (e) {
        return noModels(c, e);
      }
      let st: EngineState;
      try {
        st = await engine.start(c.args.task, { panel, judge }, c.options.session);
      } catch (e) {
        // start() refuses to clobber an existing run id.
        if (c.options.session && e instanceof Error && /already exists/i.test(e.message)) {
          return c.error({
            code: "RUN_EXISTS",
            message: e.message,
            retryable: false,
            cta: nextCta("Inspect it:", `status --session ${sessionWord(c.options.session)}`, "Show the existing run's status"),
          });
        }
        throw e;
      }
      if (unsuccessful(st)) return runError(c, st);
      if (st.needsResume) return needsResumeError(c, st.runId);
      return c.ok(
        { session: st.runId, phase: st.phase, plan: st.output },
        { cta: nextCta("Next:", `implement --session ${sessionWord(st.runId)}`, "Run the implementation fusion") },
      );
    },
  });

  cli.command("implement", {
    description: "Advance a durable run through implementation.",
    options: z.object({ session: z.string() }),
    output: z.object({ ...baseCommandOutput, implementation: looseOutput }),
    examples: [{ options: { session: "sf-123" }, description: "Run implementation" }],
    async run(c) {
      if (!sessionExists(engine, c.options.session)) return missingSession(c, c.options.session);

      const cur = await engine.state(c.options.session);
      if (unsuccessful(cur)) return runError(c, cur);
      if (cur.needsResume) return needsResumeError(c, c.options.session);
      if (isTerminalPhase(cur.phase)) return terminalError(c, c.options.session, cur.phase);
      if (cur.phase !== "plan") {
        return wrongPhase(c, c.options.session, commandFor(cur), "Run the current phase command");
      }

      const st = await engine.advance(c.options.session);
      if (unsuccessful(st)) return runError(c, st);
      if (st.needsResume) return needsResumeError(c, c.options.session);
      return c.ok(
        { session: c.options.session, phase: st.phase, implementation: st.output },
        { cta: nextCta("Next:", `review --session ${sessionWord(c.options.session)}`, "Run the review fusion") },
      );
    },
  });

  cli.command("review", {
    description: "Advance a durable run through review.",
    options: z.object({ session: z.string() }),
    output: z.object({
      ...baseCommandOutput,
      verdict: looseOutput,
      lgtm: z.boolean(),
    }),
    examples: [{ options: { session: "sf-123" }, description: "Run review" }],
    async run(c) {
      if (!sessionExists(engine, c.options.session)) return missingSession(c, c.options.session);

      const cur = await engine.state(c.options.session);
      if (unsuccessful(cur)) return runError(c, cur);
      if (cur.needsResume) return needsResumeError(c, c.options.session);
      if (isTerminalPhase(cur.phase)) return terminalError(c, c.options.session, cur.phase);
      // An LGTM whose acknowledgement never ran: skip straight to acknowledging it.
      const unacknowledged = cur.phase === "review" && cur.pendingGate !== null && cur.lgtm === true;
      if (!unacknowledged && cur.phase !== "implement" && cur.phase !== "fix") {
        return wrongPhase(c, c.options.session, commandFor(cur), "Run the current phase command");
      }

      const st = unacknowledged ? cur : await engine.advance(c.options.session);
      if (unsuccessful(st)) return runError(c, st);
      // No verdict produced (e.g. the review synth failed): the run is now
      // mid-flight. Don't pretend lgtm:false and send the user to `fix`.
      if (st.needsResume || st.lgtm === null) return needsResumeError(c, c.options.session);
      if (st.phase === "exhausted") {
        // Approving the last fix ended the run. No review ran, so there is no
        // verdict; st.output is the last fix, which `result` shows.
        return c.ok(
          { session: c.options.session, phase: st.phase, verdict: null, lgtm: false },
          { cta: nextCta("Review budget exhausted:", `result --session ${sessionWord(c.options.session)}`, "Show the last fix") },
        );
      }
      if (st.lgtm === true) {
        const done = await engine.advance(c.options.session);
        if (unsuccessful(done)) return runError(c, done);
        if (done.needsResume) return needsResumeError(c, c.options.session);
        return c.ok(
          { session: c.options.session, phase: done.phase, verdict: st.output, lgtm: true },
          { cta: nextCta("Done - LGTM", `result --session ${sessionWord(c.options.session)}`, "Show the final result") },
        );
      }

      return c.ok(
        { session: c.options.session, phase: "review", verdict: st.output, lgtm: false },
        { cta: nextCta("Next:", `fix --session ${sessionWord(c.options.session)}`, "Run the fix fusion") },
      );
    },
  });

  cli.command("fix", {
    description: "Advance a durable run through fix.",
    options: z.object({ session: z.string() }),
    output: z.object({ ...baseCommandOutput, fix: looseOutput }),
    examples: [{ options: { session: "sf-123" }, description: "Run fix" }],
    async run(c) {
      if (!sessionExists(engine, c.options.session)) return missingSession(c, c.options.session);

      const cur = await engine.state(c.options.session);
      if (unsuccessful(cur)) return runError(c, cur);
      if (cur.needsResume) return needsResumeError(c, c.options.session);
      if (isTerminalPhase(cur.phase)) return terminalError(c, c.options.session, cur.phase);
      if (!(cur.phase === "review" && cur.lgtm === false)) {
        return wrongPhase(c, c.options.session, commandFor(cur), "Run the current phase command");
      }

      const st = await engine.advance(c.options.session);
      if (unsuccessful(st)) return runError(c, st);
      if (st.needsResume) return needsResumeError(c, c.options.session);
      return c.ok(
        { session: c.options.session, phase: st.phase, fix: st.output },
        { cta: nextCta("Next:", `review --session ${sessionWord(c.options.session)}`, "Review the fixed changes") },
      );
    },
  });

  cli.command("resume", {
    description: "Resume a run interrupted mid-step (crash recovery).",
    options: z.object({ session: z.string() }),
    output: z.object({ ...baseCommandOutput, lgtm: z.boolean().nullable() }),
    examples: [{ options: { session: "sf-123" }, description: "Resume an interrupted run" }],
    async run(c) {
      if (!sessionExists(engine, c.options.session)) return missingSession(c, c.options.session);
      let st = await engine.resume(c.options.session);
      if (unsuccessful(st)) return runError(c, st);
      // If recovery landed on an LGTM verdict awaiting acknowledgement, finish
      // it (mirrors the review command's auto-ack) so the run reaches `done`.
      if (st.phase === "review" && st.pendingGate && st.lgtm === true) {
        st = await engine.advance(c.options.session);
        if (unsuccessful(st)) return runError(c, st);
      }
      const next = nextCommandFor(c.options.session, st);
      return c.ok(
        { session: c.options.session, phase: st.phase, lgtm: st.lgtm },
        next ? { cta: nextCta(next.label, next.command, next.description) } : undefined,
      );
    },
  });

  cli.command("reject", {
    description: "Deny the pending durable gate and stop the run.",
    options: z.object({
      session: z.string(),
      note: z.string().optional(),
    }),
    output: z.object({ session: z.string(), phase: z.string() }),
    examples: [{ options: { session: "sf-123" }, description: "Reject the pending gate" }],
    async run(c) {
      if (!sessionExists(engine, c.options.session)) return missingSession(c, c.options.session);
      const cur = await engine.state(c.options.session);
      if (unsuccessful(cur)) return runError(c, cur);
      if (cur.needsResume) return needsResumeError(c, c.options.session);
      if (isTerminalPhase(cur.phase)) return terminalError(c, c.options.session, cur.phase);
      const st = await engine.advance(c.options.session, "deny", c.options.note);
      if (unsuccessful(st)) return runError(c, st);
      return c.ok({ session: c.options.session, phase: st.phase });
    },
  });

  cli.command("status", {
    description: "Show durable run status.",
    options: z.object({ session: z.string() }),
    output: z.object({
      session: z.string(),
      status: z.string(),
      phase: z.string(),
      iteration: z.number(),
      lgtm: z.boolean().nullable(),
      pendingGate: z.string().nullable(),
      needsResume: z.boolean(),
      terminal: z.boolean(),
      hasOutput: z.boolean(),
    }),
    examples: [{ options: { session: "sf-123" }, description: "Check run status" }],
    async run(c) {
      if (!sessionExists(engine, c.options.session)) return missingSession(c, c.options.session);
      const st = await engine.state(c.options.session);
      return c.ok({
        session: c.options.session,
        status: st.status,
        phase: st.phase,
        iteration: st.iteration,
        lgtm: st.lgtm,
        pendingGate: st.pendingGate,
        needsResume: st.needsResume,
        terminal: unsuccessful(st) || isTerminalPhase(st.phase),
        hasOutput: st.output !== undefined,
      });
    },
  });

  cli.command("result", {
    description: "Show the current durable run output.",
    options: z.object({ session: z.string() }),
    output: z.object({
      session: z.string(),
      phase: z.string(),
      lgtm: z.boolean().nullable(),
      status: z.string(),
      output: looseOutput,
    }),
    examples: [{ options: { session: "sf-123" }, description: "Show run output" }],
    async run(c) {
      if (!sessionExists(engine, c.options.session)) return missingSession(c, c.options.session);
      const st = await engine.state(c.options.session);
      return c.ok({ session: c.options.session, status: st.status, phase: st.phase, lgtm: st.lgtm, output: st.output ?? null });
    },
  });

  cli.command("fuse", {
    description: "Run one raw fusion prompt.",
    args: z.object({ prompt: z.string().describe("Prompt to run through the fusion") }),
    options: z.object({
      panel: z
        .string()
        .optional()
        .describe(
          "Comma-separated models: account labels, subscription providers (claude-code, codex, gemini), or openrouter:<vendor/model> / compat:<model>. Defaults to your registered subscriptions.",
        ),
      judge: z.string().optional().describe("Judge model (same id forms as --panel)"),
    }),
    output: z.object({
      answer: z.string(),
      // The schemas the fusion itself validates against, so the CLI cannot drift from them.
      judgment,
      panel: z.array(panelResponse),
      warnings: z.array(z.string()).optional(),
    }),
    examples: [{ args: { prompt: "Compare these approaches" }, description: "Run a raw fusion" }],
    async run(c) {
      let panel: string[];
      let judge: string;
      try {
        // Resolve BOTH here so a NO_MODELS failure (panel or judge) is caught;
        // otherwise the judge default throws deep inside runFusion, unhandled.
        panel = splitList(c.options.panel) ?? defaultPanel();
        judge = blankToUndefined(c.options.judge) ?? defaultJudge();
      } catch (e) {
        return noModels(c, e);
      }
      let result: FuseResult;
      try {
        result = await fuseRaw({ prompt: c.args.prompt, panel, judge });
      } catch (error) {
        if (!(error instanceof FusionError)) throw error;
        return c.error({ code: "FUSION_FAILED", message: error.message, retryable: false });
      }
      if (unsuccessful(result)) {
        return c.error({
          code: result.status === "cancelled" ? "RUN_CANCELLED" : "FUSION_FAILED",
          message: `Fusion ${result.status}. Check the model configuration and start a new fusion.`,
          retryable: false,
        });
      }
      return c.ok({ answer: result.answer, judgment: result.judgment, panel: result.panel, warnings: result.warnings });
    },
  });

  return cli;
}

/**
 * True when `id` names an existing durable run. An id the engine rejects (a path
 * separator would escape the run directory) cannot name a run, so it is reported
 * as "not found" instead of surfacing the engine's guard as an UNKNOWN error.
 */
function sessionExists(engine: SmithersFusionsEngine, id: string): boolean {
  try {
    return existsSync(engine.dbPathFor(id));
  } catch {
    return false;
  }
}

/** `--judge ""` / `--judge "  "` means "no judge given", not a model named "". */
function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function splitList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const models = value
    .split(",")
    .map((model) => model.trim())
    .filter((model) => model.length > 0);
  return models.length > 0 ? models : undefined;
}

/** Keep the session a single POSIX shell word in both suggested commands and messages. */
function sessionWord(id: string): string {
  if (/^[a-zA-Z0-9_@%+=:,.-]+$/.test(id)) return id;
  return "'" + id.replaceAll("'", "'\\''") + "'";
}

function commandFor({ phase, lgtm }: EngineState): string {
  if (phase === "plan") return "implement";
  if (phase === "implement" || phase === "fix") return "review";
  // Only a verdict with issues has something to fix; `review` acknowledges an LGTM.
  if (phase === "review") return lgtm === false ? "fix" : "review";
  return "result";
}

/** The command to run next given a (non-error) state, for a CTA. */
function nextCommandFor(
  id: string,
  st: EngineState,
): { label: string; command: string; description: string } | null {
  if (isTerminalPhase(st.phase)) {
    return { label: "Done:", command: `result --session ${sessionWord(id)}`, description: "Show the final result" };
  }
  if (st.needsResume) {
    return { label: "Recover:", command: `resume --session ${sessionWord(id)}`, description: "Resume the interrupted run" };
  }
  switch (st.phase) {
    case "plan":
      return { label: "Next:", command: `implement --session ${sessionWord(id)}`, description: "Run the implementation fusion" };
    case "implement":
      return { label: "Next:", command: `review --session ${sessionWord(id)}`, description: "Run the review fusion" };
    case "review":
      return st.lgtm === false
        ? { label: "Next:", command: `fix --session ${sessionWord(id)}`, description: "Run the fix fusion" }
        : { label: "Next:", command: `review --session ${sessionWord(id)}`, description: "Acknowledge the review" };
    case "fix":
      return { label: "Next:", command: `review --session ${sessionWord(id)}`, description: "Review the fixed changes" };
    default:
      return null;
  }
}

type ErrorWithCta = {
  error(input: {
    code: string;
    message: string;
    retryable: boolean;
    cta: { description: string; commands: { command: string; description: string }[] };
  }): never;
};

/** A run interrupted mid-step (no pending gate but not terminal) needs `resume`. */
function needsResumeError(c: ErrorWithCta, id: string): never {
  return c.error({
    code: "NEEDS_RESUME",
    message: `Run was interrupted mid-step. Run resume --session ${sessionWord(id)} to drive it to the next gate.`,
    retryable: true,
    cta: nextCta("Recover:", `resume --session ${sessionWord(id)}`, "Resume the interrupted run"),
  });
}

function unsuccessful(run: { status: string }): boolean {
  return run.status === "failed" || run.status === "cancelled";
}

function runError(c: ErrorWithCta, st: EngineState): never {
  const cancelled = st.status === "cancelled";
  const reason = cancelled
    ? "Run was cancelled"
    : isTerminalPhase(st.phase)
      ? "The workflow failed"
      : `The ${st.phase} fusion failed`;
  return c.error({
    code: cancelled ? "RUN_CANCELLED" : "FUSION_FAILED",
    message:
      `${reason}. This run cannot be resumed. ` +
      `Run result --session ${sessionWord(st.runId)} to inspect it, or start a new run.`,
    retryable: false,
    cta: nextCta("Inspect it:", `result --session ${sessionWord(st.runId)}`, "Show run status and any current output"),
  });
}

/** A finished run (done/stopped/exhausted) cannot be advanced — point to `result`. */
function terminalError(c: ErrorWithCta, id: string, phase: string): never {
  const reason =
    phase === "stopped"
      ? "Run is stopped — a gate was denied."
      : phase === "exhausted"
        ? "Run exhausted its review budget without reaching LGTM."
        : "Run is already complete.";
  return c.error({
    code: "RUN_TERMINAL",
    message: `${reason} Run result --session ${sessionWord(id)} to view it, or start a new run.`,
    retryable: false,
    cta: nextCta("View it:", `result --session ${sessionWord(id)}`, "Show the final result"),
  });
}

function missingSession(
  c: { error(input: { code: string; message: string; retryable: boolean }): never },
  id: string,
): never {
  return c.error({
    code: "SESSION_NOT_FOUND",
    message: `Session not found: ${id}`,
    retryable: false,
  });
}

function wrongPhase(
  c: {
    error(input: {
      code: string;
      message: string;
      retryable: boolean;
      cta: { description: string; commands: { command: string; description: string }[] };
    }): never;
  },
  id: string,
  command: string,
  description: string,
): never {
  return c.error({
    code: "WRONG_PHASE",
    message: `Wrong phase for this command. Run ${command} --session ${sessionWord(id)}.`,
    retryable: false,
    cta: nextCta("Next:", `${command} --session ${sessionWord(id)}`, description),
  });
}

function noModels(
  c: { error(input: { code: string; message: string; retryable: boolean }): never },
  e: unknown,
): never {
  // The message already names `smithers agents add` (a separate CLI). No `cta`
  // here: incur prefixes the bin name to cta commands, which would mislead it
  // into `smithers-fusions smithers agents add`.
  return c.error({
    code: "NO_MODELS",
    message: e instanceof Error ? e.message : String(e),
    retryable: false,
  });
}

function nextCta(description: string, command: string, commandDescription: string) {
  return {
    description,
    commands: [{ command, description: commandDescription }],
  };
}

export default createCli();
