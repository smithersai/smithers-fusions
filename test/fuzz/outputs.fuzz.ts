/**
 * SQL-boundary fuzz of `readOutputs` / `tableNameFor` (src/outputs.ts), against
 * a real bun:sqlite database.
 *
 *  - The table name is interpolated into SQL, so the guard must reject every
 *    name outside `[A-Za-z_][A-Za-z0-9_]*` BEFORE the database is opened.
 *  - The run id is a bound parameter, so a hostile run id (`' OR 1=1 --`) must
 *    select exactly its own rows.
 *  - Rows come back ordered by iteration, with JSON columns decoded and plain
 *    text untouched.
 */
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLatest, readOutputs, tableNameFor } from "../../src/outputs";
import { pipelineSchemas } from "../../src/pipeline";
import type { Rng } from "../../verify/diff/prng";
import { check, deepEqual, type FuzzReport, type FuzzTarget } from "./harness";

const SAFE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAME_ALPHABET = "abzAZ_09;'\"` ()-,.*/\\=%\n\t\0é".split("");
const RUN_IDS = ["run-1", "run-2", "' OR 1=1 --", "run-1'; DROP TABLE fuzz_rows; --", "%", "", "run-1\0x", "日本"];

function text(r: Rng, alphabet: readonly string[], max: number): string {
  let out = "";
  for (let i = r.int(max + 1); i > 0; i--) out += r.pick(alphabet);
  return out;
}

function identifier(r: Rng): string {
  const words = ["panel", "Response", "review", "Verdict", "final", "Answer", "URL", "HTTP", "id", "X", "v2", "plan"];
  let out = r.pick(["panel", "review", "final", "plan", "fix", "x", "_p"]);
  for (let i = r.int(4); i > 0; i--) out += r.pick(words);
  return out;
}

export const target: FuzzTarget = {
  name: "outputs-sql",
  attacks: "readOutputs / tableNameFor: table-name injection guard, run-id binding, row decoding",
  iterations: 30_000,
  run(r, iterations): FuzzReport {
    const dir = mkdtempSync(join(tmpdir(), "sf-fuzz-outputs-"));
    const dbPath = join(dir, "rows.db");
    let checks = 0;
    try {
      const db = new Database(dbPath);
      db.exec("CREATE TABLE fuzz_rows (run_id TEXT, node_id TEXT, iteration INTEGER, payload TEXT)");
      const insert = db.prepare("INSERT INTO fuzz_rows (run_id, node_id, iteration, payload) VALUES (?, ?, ?, ?)");
      const expected = new Map<string, { iteration: number; payload: unknown }[]>();
      // Readers only open the completed fixture. Commit it once instead of
      // waiting for a separate disk sync for each of the 400 rows.
      const seedRows = db.transaction(() => {
        for (let i = 0; i < 400; i++) {
          const runId = r.pick(RUN_IDS);
          const iteration = r.int(50);
          const value: unknown = r.pick<unknown>([{ a: i }, [i, "x"], "plain text", `note ${i}; DROP`, 'say "hi"', "{not json", ""]);
          const stored = typeof value === "string" ? value : JSON.stringify(value);
          insert.run(runId, `n${i}`, iteration, stored);
          const rows = expected.get(runId) ?? [];
          rows.push({ iteration, payload: value });
          expected.set(runId, rows);
        }
      });
      try {
        seedRows();
      } finally {
        db.close();
      }

      for (const [key, table] of Object.keys(pipelineSchemas).map((k) => [k, tableNameFor(k)] as const)) {
        check(SAFE.test(table), `tableNameFor(${key}) is not a safe table name`, table);
        checks++;
      }

      for (let i = 0; i < iterations; i++) {
        switch (r.int(3)) {
          case 0: {
            const name = r.bool(0.2) ? identifier(r) : text(r, NAME_ALPHABET, 12);
            let message = "";
            try {
              readOutputs(join(dir, "does-not-exist.db"), "run-1", name);
            } catch (e) {
              message = e instanceof Error ? e.message : String(e);
            }
            const rejected = message.startsWith("Unsafe SQLite table name");
            check(rejected === !SAFE.test(name), "the table-name guard and its specification disagree", { name, message });
            check(SAFE.test(name) || rejected, "an unsafe table name reached the database", name);
            checks += 2;
            break;
          }
          case 1: {
            const key = identifier(r);
            const table = tableNameFor(key);
            check(SAFE.test(table), "tableNameFor produced an unsafe table name from an identifier", { key, table });
            check(table === table.toLowerCase(), "tableNameFor left an uppercase letter", { key, table });
            check(tableNameFor(table) === table, "tableNameFor is not idempotent", { key, table });
            check(table.replaceAll("_", "") === key.toLowerCase().replaceAll("_", ""), "tableNameFor changed more than case and underscores", { key, table });
            checks += 4;
            break;
          }
          default: {
            const runId = r.pick(RUN_IDS);
            const rows = readOutputs(dbPath, runId, "fuzz_rows");
            const want = expected.get(runId) ?? [];
            check(rows.length === want.length, "a run id selected rows of another run (or lost its own)", { runId, got: rows.length, want: want.length });
            check(rows.every((row) => row.run_id === runId || typeof row.run_id !== "string"), "a foreign row was returned", runId);
            const iterationsSeen = rows.map((row) => row.iteration as number);
            check(iterationsSeen.every((it, j) => j === 0 || iterationsSeen[j - 1]! <= it), "rows are not ordered by iteration", iterationsSeen);
            const sortedWant = [...want].sort((a, b) => a.iteration - b.iteration).map((w) => w.iteration);
            check(deepEqual(iterationsSeen, sortedWant), "iteration multiset differs", { runId });
            const latest = readLatest(dbPath, runId, "fuzz_rows");
            check(deepEqual(latest, rows.at(-1)), "readLatest is not the last row", runId);
            checks += 5;
          }
        }
      }
      // Every stored payload decodes to what was written (JSON columns) or stays verbatim (plain text).
      for (const [runId, want] of expected) {
        const got = readOutputs(dbPath, runId, "fuzz_rows").map((row) => row.payload);
        const wantPayloads = want.map((w) => w.payload);
        check(deepEqual([...got].map((g) => JSON.stringify(g)).sort(), wantPayloads.map((w) => JSON.stringify(w)).sort()), "payloads changed in the round trip", runId);
        checks++;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return { iterations, checks };
  },
};
