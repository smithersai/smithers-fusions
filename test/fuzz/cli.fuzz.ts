/**
 * Adversarial argv fuzz of the CLI (src/cli.ts) and the run-id path guard
 * (src/engine.ts).
 *
 * The CLI is driven by another agent, so its inputs are untrusted text. For
 * random command lines (valid commands, unknown commands, missing/duplicated/
 * hostile flag values) the CLI must never throw out of `serve`, must emit
 * parseable JSON whenever it emits a JSON document, must never start a run with
 * an empty panel or a blank judge, and must never derive a database path
 * outside the run directory from a session id.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createCli } from "../../src/cli";
import { SmithersFusionsEngine, type EngineState } from "../../src/engine";
import type { FuseResult } from "../../src/fusion";
import type { Rng } from "../../verify/diff/prng";
import { check, type FuzzReport, type FuzzTarget } from "./harness";

const COMMANDS = ["plan", "implement", "review", "fix", "resume", "reject", "status", "result", "fuse"];
const FLAGS = ["--session", "--panel", "--judge", "--note", "--format", "--json", "--help", "--verbose", "--x", "-s", "--"];
const VALUES = [
  "sf-1",
  "unit",
  "../../etc/passwd",
  "..\\..\\x",
  "a/b",
  "/abs/path",
  "",
  " ",
  ",,,",
  "a,,b",
  " a , b ",
  "constructor",
  "__proto__",
  "claude-code",
  "openrouter:",
  "compat:m",
  "json",
  "toon",
  "yaml",
  "日本語",
  "a\0b",
  "--panel",
  "-",
  "x".repeat(5000),
  "'; DROP TABLE plan; --",
  "$(touch /tmp/pwned)",
  "task with spaces",
];
const PHASES: EngineState["phase"][] = ["plan", "implement", "review", "fix", "done", "stopped", "exhausted"];

function randomState(r: Rng, runId: string): EngineState {
  const phase = r.pick(PHASES);
  const terminal = phase === "done" || phase === "stopped" || phase === "exhausted";
  const waiting = !terminal && r.bool(0.7);
  return {
    runId,
    status: r.pick(["running", "finished", "failed", "waiting-approval", "cancelled"]),
    phase,
    pendingGate: waiting ? `${phase}-gate` : null,
    needsResume: !terminal && !waiting && r.bool(),
    iteration: r.int(17),
    lgtm: r.pick([null, true, false]),
    output: r.pick<unknown>([undefined, null, {}, { steps: [] }, "text", 7]),
  };
}

type Recorded = { starts: { task: string; panel: string[]; judge: string }[]; fuses: { panel: unknown; judge: unknown }[] };

function fakeEngine(r: Rng, dir: string, recorded: Recorded): SmithersFusionsEngine {
  const real = new SmithersFusionsEngine({ dir });
  const maybeThrow = (): void => {
    if (r.bool(0.05)) throw new Error(r.pick(["A run with id \"x\" already exists.", "disk on fire", "SQLITE_BUSY"]));
  };
  const fake = {
    dir,
    dbPathFor: (runId: string) => (r.bool(0.5) ? real.dbPathFor(runId) : join(dir, "present.db")),
    async start(task: string, config: { panel: string[]; judge: string }, runId = "sf-generated") {
      recorded.starts.push({ task, panel: config.panel, judge: config.judge });
      maybeThrow();
      return randomState(r, runId);
    },
    async advance(runId: string) {
      maybeThrow();
      return randomState(r, runId);
    },
    async resume(runId: string) {
      maybeThrow();
      return randomState(r, runId);
    },
    async state(runId: string) {
      maybeThrow();
      return randomState(r, runId);
    },
  };
  return fake as unknown as SmithersFusionsEngine;
}

function randomArgv(r: Rng): string[] {
  const argv: string[] = [];
  if (r.bool(0.35)) {
    // A well-formed start: the path that reaches engine.start / fuseRaw with parsed panel and judge.
    argv.push(r.pick(["plan", "fuse"]), r.pick(VALUES), "--panel", r.pick(VALUES), "--judge", r.pick(VALUES));
    if (r.bool(0.3)) argv.push("--session", r.pick(VALUES));
  } else if (r.bool(0.9)) argv.push(r.bool(0.9) ? r.pick(COMMANDS) : r.pick(VALUES));
  for (let i = r.int(6); i > 0; i--) {
    switch (r.int(4)) {
      case 0:
        argv.push(r.pick(VALUES));
        break;
      case 1:
        argv.push(r.pick(FLAGS));
        break;
      case 2:
        argv.push(`${r.pick(FLAGS)}=${r.pick(VALUES)}`);
        break;
      default:
        argv.push(r.pick(FLAGS), r.pick(VALUES));
    }
  }
  if (r.bool(0.8)) argv.push("--json");
  return argv;
}

export const target: FuzzTarget = {
  name: "cli-argv",
  attacks: "createCli().serve: hostile argv, session-id path traversal, panel/judge parsing",
  iterations: 6_000,
  async run(r, iterations): Promise<FuzzReport> {
    const dir = mkdtempSync(join(tmpdir(), "sf-fuzz-cli-"));
    const root = resolve(dir);
    const real = new SmithersFusionsEngine({ dir });
    const prevTTY = process.stdout.isTTY;
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    let checks = 0;
    let started = 0;
    try {
      for (let i = 0; i < iterations; i++) {
        // 1. The path guard: a session id never names a file outside the run directory.
        const id = r.bool(0.5) ? r.pick(VALUES) : `${r.pick(VALUES)}${r.pick(["", "/", "\\", "..", "/../x"])}${r.pick(VALUES)}`.slice(0, 200);
        let path: string | undefined;
        try {
          path = real.dbPathFor(id);
        } catch (e) {
          check(e instanceof Error && /Invalid run id/.test(e.message), "dbPathFor threw an undocumented error", id);
        }
        if (path !== undefined) check(dirname(resolve(path)) === root, "a session id produced a path outside the run directory", { id, path });
        checks++;

        // 2. The CLI itself.
        const recorded: Recorded = { starts: [], fuses: [] };
        const fuseRaw = async (config: { panel: unknown; judge?: unknown }): Promise<FuseResult> => {
          recorded.fuses.push({ panel: config.panel, judge: config.judge });
          if (r.bool(0.05)) throw new Error("fusion failed");
          return { answer: "final", judgment: { consensus: [], contradictions: [], uniqueInsights: [], blindSpots: [], recommendation: "", confidence: "low" }, panel: [], status: "finished" };
        };
        const cli = createCli({ engine: fakeEngine(r, dir, recorded), fuseRaw: fuseRaw as never });
        const argv = randomArgv(r);
        let out = "";
        try {
          await cli.serve(argv, { stdout: (s: string) => { out += s; }, exit: () => {}, env: {} });
        } catch (e) {
          check(false, `cli.serve threw: ${String(e)}`, argv);
        }
        const trimmed = out.trim();
        if (argv.includes("--json") && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
          try {
            JSON.parse(trimmed);
          } catch {
            check(false, "the CLI emitted a malformed JSON document", { argv, out: trimmed.slice(0, 400) });
          }
        }
        for (const call of [...recorded.starts, ...recorded.fuses] as { panel: unknown; judge: unknown }[]) {
          const panel = call.panel as unknown[];
          check(Array.isArray(panel) && panel.length > 0, "a run started with an empty panel", { argv, call });
          check(panel.every((m) => typeof m === "string" && m.trim() === m && m.length > 0), "a panel member is blank or untrimmed", { argv, call });
          check(typeof call.judge === "string" && call.judge.trim().length > 0, "a run started with a blank judge", { argv, call });
        }
        started += recorded.starts.length + recorded.fuses.length;
        checks += 2 + 3 * (recorded.starts.length + recorded.fuses.length);
      }
      // Guard against a vacuous campaign: the panel/judge properties must have been exercised.
      check(iterations < 200 || started > iterations / 50, "the campaign almost never reached engine.start / fuseRaw", { iterations, started });
    } finally {
      Object.defineProperty(process.stdout, "isTTY", { value: prevTTY, configurable: true });
      rmSync(dir, { recursive: true, force: true });
    }
    return { iterations, checks };
  },
};
