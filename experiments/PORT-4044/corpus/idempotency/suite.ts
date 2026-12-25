import assert from "node:assert/strict";
import { createIdempotency } from "./src/target";
const s = createIdempotency({ ttlMs: 1000, now: () => 0 });
let n = 0;
assert.equal(await s.run("a", "f", async () => ++n), 1);
assert.equal(await s.run("a", "f", async () => ++n), 1);
assert.equal(await s.run("b", "f", async () => ++n), 2);
await assert.rejects(s.run("c", "f", async () => Promise.reject(new Error("x"))));
