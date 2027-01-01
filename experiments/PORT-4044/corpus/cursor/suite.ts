import assert from "node:assert/strict";
import { page } from "./src/target";
const items = [1, 2, 3].map((n) => ({ id: `i${n}`, createdAt: n }));
const first = page(items, { limit: 2 });
assert.deepEqual(first.items.map((i) => i.id), ["i3", "i2"]);
const second = page(items, { limit: 2, after: first.next! });
assert.deepEqual(second.items.map((i) => i.id), ["i1"]);
assert.equal(second.next, null);
