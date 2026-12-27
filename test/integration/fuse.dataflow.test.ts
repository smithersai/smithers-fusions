import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fuse } from "../../src/fusion";
import type { PanelMember } from "../../src/types";
import { useWorkflowTimeout } from "../setup";

useWorkflowTimeout();

// The other fuse() tests use stubs that ignore their prompt, so a judge that never
// saw the panel, or a synthesizer that never saw the judgment, would pass them.

type Prompts = Record<string, string[]>;

function member(id: string, output: unknown, prompts: Prompts): PanelMember {
  return {
    id,
    spec: id,
    agent: {
      supportsNativeStructuredOutput: true,
      async generate(args?: unknown) {
        (prompts[id] ??= []).push(String((args as { prompt?: unknown }).prompt));
        return { output };
      },
    } as PanelMember["agent"],
  };
}

const JUDGED = {
  consensus: ["judged-consensus"],
  contradictions: [{ topic: "judged-topic", positions: ["judged-position"] }],
  uniqueInsights: [{ model: "a", insight: "judged-insight" }],
  blindSpots: ["judged-blindspot"],
  recommendation: "judged-recommendation",
  confidence: "high" as const,
};
const JUDGED_TEXT = ["consensus", "topic", "position", "insight", "blindspot", "recommendation"].map((k) => `judged-${k}`);

const root = mkdtempSync(join(tmpdir(), "sf-fuse-dataflow-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("fuse dataflow", () => {
  test("the judge reads every panel answer and the synthesizer reads answers plus judgment", async () => {
    const prompts: Prompts = {};
    const result = await fuse({
      prompt: "the-question",
      panel: [
        member("a", { model: "a", answer: "answer-from-a" }, prompts),
        member("b", { model: "b", answer: "answer-from-b", confidence: "low" }, prompts),
      ],
      judge: member("judge", JUDGED, prompts),
      synthesizer: member("synth", { answer: "final", caveats: [] }, prompts),
    });
    expect(result).toMatchObject({ answer: "final", judgment: JUDGED, status: "finished" });

    // One call each, all about the same question.
    expect(Object.keys(prompts).sort()).toEqual(["a", "b", "judge", "synth"]);
    for (const seen of Object.values(prompts)) {
      expect(seen).toHaveLength(1);
      expect(seen[0]).toContain("the-question");
    }
    // Panelists answer independently: neither is shown the other's answer.
    for (const id of ["a", "b"]) expect(prompts[id]![0]).not.toContain("answer-from-");
    for (const id of ["judge", "synth"]) {
      for (const answer of ["answer-from-a", "answer-from-b"]) expect(prompts[id]![0]).toContain(answer);
    }
    for (const text of JUDGED_TEXT) expect(prompts.synth![0]).toContain(text);
  });

  test("a malformed judge falls back to an empty judgment while the panel still reaches the synthesizer", async () => {
    const prompts: Prompts = {};
    const result = await fuse({
      prompt: "the-question",
      panel: [member("a", { model: "a", answer: "answer-from-a" }, prompts)],
      judge: member("judge", { recommendation: "partial-judgment" }, prompts),
      synthesizer: member("synth", { answer: "final", caveats: [] }, prompts),
    });
    expect(result.answer).toBe("final");
    expect(result.panel).toEqual([{ model: "a", answer: "answer-from-a" }]);
    // Low confidence and no findings: a failed judge must not look like an endorsement.
    expect(result.judgment).toEqual({
      consensus: [],
      contradictions: [],
      uniqueInsights: [],
      blindSpots: [],
      recommendation: "",
      confidence: "low",
    });
    expect(prompts.synth![0]).toContain("answer-from-a");
    expect(prompts.synth![0]).not.toContain("partial-judgment");
  });

  // The run database and logs hold the prompt and every answer in plain text.
  test.each([
    { outcome: "succeeds", synth: { answer: "final", caveats: [] } as unknown },
    { outcome: "fails", synth: { malformed: true } as unknown },
  ])("leaves no database or logs behind when the fusion $outcome", async ({ outcome, synth }) => {
    const prompts: Prompts = {};
    const dir = mkdtempSync(join(root, `${outcome}-`));
    const dbPath = join(dir, "run.db");
    let dbExistedDuringRun = false;
    const synthesizer = member("synth", synth, prompts);
    const generate = synthesizer.agent.generate.bind(synthesizer.agent);
    synthesizer.agent.generate = async (args) => {
      dbExistedDuringRun = existsSync(dbPath);
      return generate(args);
    };
    const run = fuse({
      prompt: "the-question",
      panel: [member("a", { model: "a", answer: "answer-from-a" }, prompts)],
      judge: member("judge", JUDGED, prompts),
      synthesizer,
      dbPath,
    });
    if (outcome === "fails") await expect(run).rejects.toThrow(/no synthesized output/);
    else expect((await run).answer).toBe("final");
    expect(dbExistedDuringRun).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });
});
