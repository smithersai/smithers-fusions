import type { StubPanel } from "../../bench/stubs";
const head = `import { createLimiter } from "../src/target";\n`;
export default [
  [
    { claim: "tokens come back gradually, not all at once", code: `${head}export default (t) => { let now = 0; const l = createLimiter({ capacity: 4, refillPerSec: 2, now: () => now }); for (let i = 0; i < 4; i++) l.take("k"); now = 500; t.equal(l.take("k").ok, true, "one token after 500 ms"); t.equal(l.take("k").ok, false, "only one token after 500 ms"); };` },
    { claim: "a refusal says when to retry", code: `${head}export default (t) => { const l = createLimiter({ capacity: 1, refillPerSec: 2, now: () => 0 }); l.take("k"); t.equal(l.take("k"), { ok: false, retryAfterMs: 500 }); };` },
  ],
  [
    { claim: "an idle bucket never exceeds capacity", code: `${head}export default (t) => { let now = 0; const l = createLimiter({ capacity: 3, refillPerSec: 1, now: () => now }); l.take("k"); now = 1e6; for (let i = 0; i < 3; i++) t.equal(l.take("k"), { ok: true, retryAfterMs: 0 }); t.equal(l.take("k").ok, false); };` },
    { claim: "a refused take spends nothing", code: `${head}export default (t) => { const l = createLimiter({ capacity: 3, refillPerSec: 1, now: () => 0 }); l.take("k", 2); t.equal(l.take("k", 2), { ok: false, retryAfterMs: 1000 }); t.equal(l.take("k", 1), { ok: true, retryAfterMs: 0 }); };` },
  ],
  [
    { claim: "asking for more than capacity can never succeed", code: `${head}export default (t) => { const l = createLimiter({ capacity: 3, refillPerSec: 1, now: () => 0 }); t.equal(l.take("k", 4), { ok: false, retryAfterMs: Infinity }); t.equal(l.take("k", 3), { ok: true, retryAfterMs: 0 }); };` },
    { claim: "waiting exactly retryAfterMs is enough", code: `${head}export default (t) => { let now = 0; const l = createLimiter({ capacity: 2, refillPerSec: 3, now: () => now }); l.take("k", 2); const r = l.take("k"); t.equal(r.retryAfterMs, 334); now += r.retryAfterMs - 1; t.equal(l.take("k").ok, false); now += 1; t.equal(l.take("k").ok, true); };` },
  ],
] satisfies StubPanel;
