/**
 * Scripted panel behind a loopback, OpenAI-compatible endpoint.
 *
 * These are NOT models: burst, refill, idle and referee are small deterministic
 * programs. The shipped smithers-fusions CLI reaches them through its
 * documented `compat:<model>` ids, so the CLI itself runs unmodified, offline,
 * with no account and no model call.
 *
 * Findings are not hard-coded. In a review each panelist runs one real check
 * against the file on disk and answers with the result; the judge reads those
 * answers out of its prompt; the synthesizer reads the judgment out of its own
 * prompt. The verdict depends on data that travelled through the real pipeline.
 *
 *   bun panel_server.ts <limiter.ts>   prints the port it listens on
 */
import { runChecks } from "./accept";

const file = process.argv[2]!;

async function panelist(id: string, text: string): Promise<unknown> {
  if (!text.includes("Review the changes below")) {
    return { model: id, answer: `Use a token bucket and verify the ${id} case.`, confidence: "high" };
  }
  const c = (await runChecks(file)).find((check) => check.id === id)!;
  return { model: id, answer: `${c.ok ? "PASS" : "FAIL"} ${c.id}: want ${c.want}, got ${c.got}`, confidence: "high" };
}

function judge(text: string): unknown {
  const answers = [...text.matchAll(/^Answer: (.*)$/gm)].map((m) => m[1]!);
  const failed = answers.filter((a) => a.startsWith("FAIL"));
  return {
    consensus: answers.filter((a) => !a.startsWith("FAIL")),
    contradictions: [],
    uniqueInsights: [],
    blindSpots: failed,
    recommendation: failed.length > 0 ? "Do not merge" : "Proceed",
    confidence: "high",
  };
}

function synthesize(text: string): unknown {
  const change = (description: string) => [{ file: "limiter.ts", description }];
  if (text.includes("Create an implementation plan")) {
    return {
      steps: [
        { title: "Add a token bucket", detail: "capacity 5, refill 1 token per second" },
        { title: "Check three cases", detail: "burst, refill, idle" },
      ],
      risks: ["An idle client may bank unlimited tokens"],
      files: ["limiter.ts"],
    };
  }
  if (text.includes("Implement the task")) return { summary: "Token bucket drafted", changes: change("Add createLimiter") };
  if (text.includes("Fix the reviewed issues")) {
    return { summary: "Cap the refill", changes: change("Clamp tokens with Math.min(capacity, ...)") };
  }
  const failed = [...new Set([...text.matchAll(/"(FAIL [^"]*)"/g)].map((m) => m[1]!))];
  return {
    lgtm: failed.length === 0,
    summary: failed.length === 0 ? "All three checks pass" : `${failed.length} check failed`,
    issues: failed.map((description) => ({ severity: "high", file: "limiter.ts", description })),
  };
}

function sse(model: string, text: string): Response {
  const item = { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
  const response = { id: "resp_1", object: "response", created_at: 0, model, status: "completed", output: [item], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
  const events = [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
  const body = events.map((e, i) => `event: ${e.type}\ndata: ${JSON.stringify({ ...e, sequence_number: i })}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/responses") return new Response("not found", { status: 404 });
    const body = (await req.json()) as { model: string; input: { content: string | { text: string }[] }[] };
    const text = body.input
      .flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.map((c) => c.text)))
      .join("\n");
    const out = body.model !== "referee" ? await panelist(body.model, text) : text.includes("You are judging") ? judge(text) : synthesize(text);
    return sse(body.model, JSON.stringify(out));
  },
});
console.log(server.port);
