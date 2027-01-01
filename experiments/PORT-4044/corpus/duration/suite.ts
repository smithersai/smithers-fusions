import assert from "node:assert/strict";
import { parseDuration } from "./src/target";
assert.equal(parseDuration("90s"), 90000);
assert.equal(parseDuration("250ms"), 250);
assert.equal(parseDuration("2d"), 172800000);
assert.throws(() => parseDuration("soon"), RangeError);
