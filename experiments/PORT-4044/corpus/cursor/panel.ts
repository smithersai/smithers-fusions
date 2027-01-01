import type { StubPanel } from "../../bench/stubs";
const head = `import { page } from "../src/target";\nconst at = (id, createdAt) => ({ id, createdAt });\nconst ids = (p) => p.items.map((i) => i.id).join("");\n`;
export default [
  [
    { claim: "an insert at the top does not repeat items", code: `${head}export default (t) => { const all = [at("a", 3), at("b", 2), at("c", 1)]; const p = page(all, { limit: 1 }); t.equal(ids(p), "a"); t.equal(ids(page([at("z", 9), ...all], { limit: 2, after: p.next })), "bc"); };` },
    { claim: "ties are ordered by id and the input is not mutated", code: `${head}export default (t) => { const all = [at("c", 1), at("a", 1), at("b", 1)]; t.equal(ids(page(all, { limit: 5 })), "abc"); t.equal(all.map((i) => i.id).join(""), "cab"); };` },
  ],
  [
    { claim: "deleting the cursor item does not skip its successor", code: `${head}export default (t) => { const all = [at("a", 3), at("b", 2), at("c", 1)]; const p = page(all, { limit: 1 }); t.equal(ids(page(all.slice(1), { limit: 5, after: p.next })), "bc"); };` },
    { claim: "limit is clamped to 1..100", code: `${head}export default (t) => { const all = Array.from({ length: 150 }, (_, i) => at("i" + i, i)); t.equal(page(all, { limit: 1000 }).items.length, 100); t.equal(page(all, { limit: 0 }).items.length, 1); };` },
  ],
  [
    { claim: "a walk over ties visits every item once and ends with null", code: `${head}export default (t) => { const all = "gfedcba".split("").map((id) => at(id, id < "d" ? 1 : 2)); let after, seen = "", n = 0; do { const p = page(all, { limit: 2, after }); seen += ids(p); after = p.next ?? undefined; } while (after !== undefined && ++n < 10); t.equal(seen, "defgabc"); t.equal(page(all, { limit: 7 }).next, null); };` },
    { claim: "a malformed cursor is refused", code: `${head}export default async (t) => { for (const after of ["nope", "", ":a", "x:a"]) await t.throws(() => page([at("a", 1)], { limit: 1, after }), "accepted " + JSON.stringify(after)); };` },
  ],
] satisfies StubPanel;
