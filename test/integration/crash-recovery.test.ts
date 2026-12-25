import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SmithersFusionsEngine } from "../../src/engine";
import type { PhaseRole } from "../../src/pipeline";
import type { AgentLike } from "../../src/types";

// engine.resume.test.ts reconstructs a crash by deleting the failed node's rows.
// Here a separate process is really killed mid-fusion, so the run is recovered
// from whatever the runtime left on disk (in-progress attempt, dead owner pid).

const dir = mkdtempSync(join(tmpdir(), "sf-crash-"));
const script = join(import.meta.dir, "fixtures", "crash-step.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const CONFIG = { panel: ["panel/a", "panel/b"], judge: "judge/j", synthesizer: "synth/s" };
const PLAN = { steps: [{ title: "s", detail: "approved-plan-detail" }], risks: [], files: [] };
const IMPLEMENTATION = { summary: "recovered implementation", changes: [] };

function recordingAgents(synth: unknown) {
  const calls: { member: string; prompt: string }[] = [];
  const agentFor = (model: string, role: PhaseRole): AgentLike =>
    ({
      supportsNativeStructuredOutput: true,
      async generate(args?: unknown) {
        calls.push({ member: `${role}=${model}`, prompt: String((args as { prompt?: unknown }).prompt) });
        if (role === "panelist") return { output: { model, answer: `<rerun answer ${model}>` } };
        if (role === "synthesizer") return { output: synth };
        return {
          output: {
            consensus: [],
            contradictions: [],
            uniqueInsights: [],
            blindSpots: [],
            recommendation: "<rerun recommendation>",
            confidence: "high",
          },
        };
      },
    }) as AgentLike;
  return { calls, agentFor };
}

/** The runtime treats a run as alive for a while after its last heartbeat; skip that wait. */
function ageHeartbeat(runId: string): void {
  const db = new Database(join(dir, `${runId}.db`));
  try {
    const { changes } = db
      .query("UPDATE _smithers_runs SET heartbeat_at_ms = heartbeat_at_ms - 3600000 WHERE run_id = ? AND status = 'running'")
      .run(runId);
    expect(changes).toBe(1);
  } finally {
    db.close();
  }
}

describe("recovery after the process is killed mid-fusion", () => {
  test.each([
    { killed: "judge", rerun: ["judge=judge/j", "synthesizer=synth/s"], recommendation: "<rerun recommendation>" },
    { killed: "synthesizer", rerun: ["synthesizer=synth/s"], recommendation: "<before-crash recommendation>" },
  ])(
    "killed in the $killed: resume reuses finished work and reaches the next gate",
    async ({ killed, rerun, recommendation }) => {
      const runId = `killed-${killed}`;
      const started = await new SmithersFusionsEngine({ dir, agentFor: recordingAgents(PLAN).agentFor }).start(
        "task",
        CONFIG,
        runId,
      );
      expect(started.pendingGate).toBe("plan-gate");

      const child = Bun.spawn(["bun", "run", script, killed, dir, runId], { stdout: "ignore", stderr: "ignore" });
      await child.exited;
      expect(child.signalCode).toBe("SIGKILL");

      // The gate approval survived the crash and the run asks to be resumed.
      const { calls, agentFor } = recordingAgents(IMPLEMENTATION);
      const newEngine = () => new SmithersFusionsEngine({ dir, agentFor });
      expect(await newEngine().state(runId)).toMatchObject({
        phase: "implement",
        pendingGate: null,
        needsResume: true,
        status: "running",
      });

      ageHeartbeat(runId);
      expect(await newEngine().resume(runId)).toMatchObject({
        phase: "implement",
        pendingGate: "impl-gate",
        needsResume: false,
        status: "waiting-approval",
        output: IMPLEMENTATION,
      });

      // Only the unfinished members are called again: finished answers are not re-billed.
      expect(calls.map((c) => c.member)).toEqual([...rerun]);
      // ...and they work from the answers, judgment and approved plan saved before the crash.
      for (const { prompt } of calls) {
        expect(prompt).toContain("approved-plan-detail");
        for (const model of CONFIG.panel) expect(prompt).toContain(`<before-crash answer ${model}>`);
      }
      expect(calls.at(-1)!.prompt).toContain(recommendation);
    },
    60_000,
  );
});
