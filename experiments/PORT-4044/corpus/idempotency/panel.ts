import type { StubPanel } from "../../bench/stubs";
const head = `import { createIdempotency } from "../src/target";\n`;
export default [
  [
    { claim: "concurrent duplicates run once", code: `${head}export default async (t) => { let n = 0; const s = createIdempotency({ ttlMs: 1000, now: () => 0 }); const f = async () => { await null; return ++n; }; t.equal(await Promise.all([s.run("k", "a", f), s.run("k", "a", f)]), [1, 1]); t.equal(n, 1); };` },
    { claim: "a failure releases the key", code: `${head}export default async (t) => { const s = createIdempotency({ ttlMs: 1000, now: () => 0 }); await t.throws(() => s.run("k", "a", async () => { throw new Error("boom"); })); t.equal(await s.run("k", "a", async () => 7), 7); };` },
  ],
  [
    { claim: "reusing a key for another request is a conflict", code: `${head}export default async (t) => { const s = createIdempotency({ ttlMs: 1000, now: () => 0 }); await s.run("k", "a", async () => 1); let code; try { await s.run("k", "b", async () => 2); } catch (e) { code = e.code; } t.equal(code, "IDEMPOTENCY_CONFLICT"); };` },
    { claim: "a stored value is replayed before the ttl", code: `${head}export default async (t) => { let now = 10; const s = createIdempotency({ ttlMs: 1000, now: () => now }); await s.run("k", "a", async () => 1); now = 1009; t.equal(await s.run("k", "a", async () => 2), 1); };` },
  ],
  [
    { claim: "a key expires at exactly ttlMs", code: `${head}export default async (t) => { let now = 10; const s = createIdempotency({ ttlMs: 1000, now: () => now }); await s.run("k", "a", async () => 1); now = 1010; t.equal(await s.run("k", "b", async () => 2), 2); };` },
    { claim: "a conflict is reported while the first call is in flight", code: `${head}export default async (t) => { const s = createIdempotency({ ttlMs: 1000, now: () => 0 }); let go; const first = s.run("k", "a", () => new Promise((r) => { go = r; })); await t.throws(() => s.run("k", "b", async () => 2)); go(5); t.equal(await first, 5); };` },
  ],
] satisfies StubPanel;
