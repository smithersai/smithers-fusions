/**
 * Trace ONE runFusion() request through the real runtime with scripted agents.
 *   bun trace_fuse.ts [--module /abs/path/to/index.ts] > ../data/trace.json
 * Panelist "clean" answers normally, "nested" double-encodes its answer the way
 * CLI harnesses do, and "down" always throws. Agents sleep briefly so the bars
 * are visible; the sleeps are declared in the output and are not model latency.
 */
const at = process.argv.indexOf("--module");
const modulePath = at === -1 ? "../../../../src/index" : process.argv[at + 1]!;
const { runFusion } = (await import(modulePath)) as typeof import("../../../../src/index");

const SLEEP_MS: Record<string, number> = { clean: 120, nested: 200, down: 60, referee: 150, writer: 150 };
type Span = { agent: string; attempt: number; start: number; end: number; ok: boolean; promptChars: number; answersSeen: string[] };
const spans: Span[] = [];
const t0 = performance.now();
const now = () => Math.round((performance.now() - t0) * 10) / 10;

function scripted(id: string, output: unknown) {
  let attempt = 0;
  return {
    id,
    supportsNativeStructuredOutput: true,
    async generate(args?: unknown) {
      const raw = (args as { prompt?: unknown } | undefined)?.prompt;
      const prompt = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
      const span: Span = {
        agent: id, attempt: ++attempt, start: now(), end: 0, ok: output !== undefined, promptChars: prompt.length,
        answersSeen: [...prompt.matchAll(/^\d+\. Model: (.*)$/gm)].map((m) => m[1]!),
      };
      await Bun.sleep(SLEEP_MS[id]!);
      span.end = now();
      spans.push(span);
      if (output === undefined) throw new Error("scripted outage");
      return { output };
    },
  };
}

const nestedAnswer = { model: "nested", answer: "Store the key with the response", confidence: "medium" };
const result = await runFusion({
  prompt: "How do I add idempotency keys safely?",
  panel: [
    scripted("clean", { model: "clean", answer: "Unique index on the key", confidence: "high" }),
    scripted("nested", { model: "", answer: JSON.stringify(nestedAnswer) }),
    scripted("down", undefined),
  ] as never,
  judge: scripted("referee", {
    consensus: ["Persist the key"], contradictions: [],
    uniqueInsights: [{ model: "nested", insight: "Replay the stored response" }],
    blindSpots: ["Key expiry"], recommendation: "Combine both answers", confidence: "high",
  }) as never,
  synthesizer: scripted("writer", { answer: "Unique index plus stored response", caveats: ["Choose an expiry"] }) as never,
});
const total = now();
process.stdout.write(JSON.stringify({ bun: Bun.version, sleepMs: SLEEP_MS, totalMs: total, spans, result }, null, 1) + "\n", () => process.exit(0));
