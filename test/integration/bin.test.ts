import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bin = join(import.meta.dir, "..", "..", "src", "bin.ts");

async function run(args: string[], dir: string): Promise<{ code: number; stdout: string }> {
  const proc = Bun.spawn(["bun", "run", bin, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, SMITHERS_FUSIONS_DIR: dir, SMITHERS_HOME: dir },
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { code, stdout };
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
