import assert from "node:assert/strict";
import { createLimiter } from "./src/target";
const l = createLimiter({ capacity: 2, refillPerSec: 1, now: () => 0 });
assert.equal(l.take("a").ok, true);
assert.equal(l.take("a").ok, true);
assert.equal(l.take("a").ok, false);
assert.equal(l.take("b").ok, true);
