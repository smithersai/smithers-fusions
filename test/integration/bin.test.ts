import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bin = join(import.meta.dir, "..", "..", "src", "bin.ts");

/** Resolves to the exit code, or "still running" (and kills the process) if it does not exit by itself. */
async function exitOf(proc: Bun.Subprocess, withinMs = 30_000): Promise<number | "still running"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"still running">((resolve) => {
    timer = setTimeout(() => resolve("still running"), withinMs);
  });
  const outcome = await Promise.race([proc.exited, deadline]);
  clearTimeout(timer);
  proc.kill("SIGKILL");
  return outcome;
}

async function run(
  args: string[],
  dir: string,
  env: Record<string, string> = {},
): Promise<{ code: number | "still running"; stdout: string }> {
  const proc = Bun.spawn(["bun", "run", bin, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, SMITHERS_FUSIONS_DIR: dir, SMITHERS_HOME: dir, ...env },
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), exitOf(proc)]);
  return { code, stdout };
}

/**
 * A loopback OpenAI-compatible model, so the REAL binary can run a fusion with no
 * network. Its one reply has the fields of every fusion schema; zod drops the
 * ones a given schema does not declare.
 */
function stubModel(answer = "a"): { env: Record<string, string>; requests: () => number; stop: () => void } {
  const panelAndAnswer = { model: "stub", answer, caveats: [], confidence: "high" };
  const judgment = { consensus: [], contradictions: [], uniqueInsights: [], blindSpots: [], recommendation: "r" };
  const phases = { steps: [{ title: "s", detail: "d" }], risks: [], files: [], summary: "ok", changes: [], lgtm: true, issues: [] };
  const text = JSON.stringify({ ...panelAndAnswer, ...judgment, ...phases });
  const message = { id: "m", type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] };
  const events = [
    { type: "response.output_item.added", output_index: 0, item: { ...message, content: [] } },
    { type: "response.output_text.delta", item_id: "m", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: message },
    { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
  ];
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return {
    env: { OPENAI_BASE_URL: `http://127.0.0.1:${server.port}/v1`, OPENAI_API_KEY: "stub", NO_PROXY: "127.0.0.1" },
    requests: () => requests,
    stop: () => void server.stop(true),
  };
}

test("bin: --json emits one parseable JSON document and the process exits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-bin-"));
  try {
    const missing = await run(["status", "--session", "no-such-run", "--json"], dir);
    expect(JSON.parse(missing.stdout).code).toBe("SESSION_NOT_FOUND");
    expect(missing.code).not.toBe(0);

    // A session id that would escape the run directory is "not found", not a crash.
    const escaping = await run(["result", "--session", "../../etc/passwd", "--format", "json"], dir);
    expect(JSON.parse(escaping.stdout).code).toBe("SESSION_NOT_FOUND");

    // An empty registry and no --panel: a typed NO_MODELS error, not a stack trace.
    const noModels = await run(["fuse", "q", "--json"], dir);
    expect(JSON.parse(noModels.stdout).code).toBe("NO_MODELS");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("bin: --mcp serves the nine commands as tools, by name", async () => {
  // incur 0.4.15 changed its default to four search-and-call meta tools. The README, the skill and
  // every client snippet name the commands, so the server must list them directly.
  const dir = mkdtempSync(join(tmpdir(), "sf-mcp-"));
  try {
    const proc = Bun.spawn(["bun", "run", bin, "--mcp"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, SMITHERS_FUSIONS_DIR: dir, SMITHERS_HOME: dir },
    });
    const send = (message: object) => proc.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });

    let buffered = "";
    let names: string[] | undefined;
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      buffered += decoder.decode(chunk, { stream: true });
      const reply = buffered
        .split("\n")
        .filter((line) => line.startsWith("{") && line.endsWith("}"))
        .map((line) => JSON.parse(line) as { id?: number; result?: { tools: { name: string }[] } })
        .find((message) => message.id === 2);
      if (reply) {
        names = reply.result?.tools.map((tool) => tool.name).sort();
        break;
      }
    }
    proc.kill();
    await proc.exited;
    expect(names).toEqual(["fix", "fuse", "implement", "plan", "reject", "result", "resume", "review", "status"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

const models = ["--panel", "compat:stub", "--judge", "compat:stub"];

test("bin: a command that ran a fusion exits 0 by itself, with its whole result on stdout", async () => {
  // Every other test here stops at an error, which incur exits on. A SUCCESSFUL fusion command printed
  // its result and then never exited, so the calling agent's shell blocked until its own timeout.
  const dir = mkdtempSync(join(tmpdir(), "sf-exit-"));
  const answer = "x".repeat(1_000_000); // far beyond a pipe buffer: exiting must not cut the output short
  const model = stubModel();
  const wordy = stubModel(answer);
  try {
    const raw = run(["fuse", "q", ...models, "--json"], dir, wordy.env);
    for (const [args, phase] of [
      [["plan", "t", ...models, "--session", "r"], "plan"],
      [["implement", "--session", "r"], "implement"],
      [["review", "--session", "r"], "done"],
      [["plan", "t", ...models, "--session", "denied"], "plan"],
      [["reject", "--session", "denied"], "stopped"],
    ] as const) {
      const { code, stdout } = await run([...args, "--json"], dir, model.env);
      expect([args[0], code]).toEqual([args[0], 0]);
      expect(stdout).toContain(`"phase": "${phase}"`);
    }
    const { code, stdout } = await raw;
    expect(code).toBe(0);
    expect(stdout.trimEnd().endsWith("}")).toBe(true);
    expect(stdout).toContain(`"answer": "${answer}"`);
  } finally {
    model.stop();
    wordy.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);

test("bin: --mcp keeps serving after a fusion, then finishes the call in flight and exits when the client hangs up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-mcp-exit-"));
  const model = stubModel();
  try {
    const proc = Bun.spawn(["bun", "run", bin, "--mcp"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, SMITHERS_FUSIONS_DIR: dir, SMITHERS_HOME: dir, ...model.env },
    });
    let output = "";
    void (async () => {
      for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) output += chunk;
    })();
    const send = (message: object) => {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      proc.stdin.flush();
    };
    const request = async (id: number, method: string, params: object): Promise<string> => {
      send({ id, method, params });
      while (proc.exitCode === null) {
        const lines = output.split("\n").slice(0, -1); // the last piece may still be incomplete
        const reply = lines.find((line) => line.startsWith("{") && line.endsWith("}") && JSON.parse(line).id === id);
        if (reply) return reply;
        await Bun.sleep(5);
      }
      throw new Error(`the server exited before answering request ${id}`);
    };

    await request(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    send({ method: "notifications/initialized" });
    // Two fusions through ONE server: the first must not shut down what the second needs.
    const plan = { task: "t", panel: "compat:stub", judge: "compat:stub", session: "r" };
    expect(await request(2, "tools/call", { name: "plan", arguments: plan })).toContain('\\"phase\\":\\"plan\\"');
    const implemented = await request(3, "tools/call", { name: "implement", arguments: { session: "r" } });
    expect(implemented).toContain('\\"phase\\":\\"implement\\"');

    // Hang up while `review` is asking its panel. Its models are already paid for, and an LGTM review
    // advances the run twice, so the server must not stop until the whole command has settled.
    const before = model.requests();
    send({ id: 4, method: "tools/call", params: { name: "review", arguments: { session: "r" } } });
    while (model.requests() === before) await Bun.sleep(5);
    proc.stdin.end();
    expect(await exitOf(proc)).toBe(0);

    const status = await run(["status", "--session", "r", "--json"], dir);
    expect(JSON.parse(status.stdout)).toMatchObject({ phase: "done", lgtm: true, needsResume: false });
  } finally {
    model.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
