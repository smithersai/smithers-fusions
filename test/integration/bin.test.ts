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
