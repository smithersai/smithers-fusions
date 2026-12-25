import type { Rng } from "../../bench/oracle";
type Item = { id: string; createdAt: number };
// The cursor text is opaque, so compare what a caller sees, never the string.
export default (m: any, r: Rng): unknown => {
  let items: Item[] = Array.from({ length: r.int(0, 14) }, (_, i) => ({ id: `i${i}`, createdAt: r.int(-2, 4) }));
  const seen: unknown[] = [];
  let after: string | undefined;
  for (let k = 0; k < 20; k++) {
    const input = [...items];
    const p = m.page(input, { limit: r.int(0, 5), after });
    seen.push(p.items.map((i: Item) => i.id), p.next === null, input.map((i) => i.id));
    if (p.next === null) break;
    after = p.next;
    if (r.int(0, 2) === 0) items = [{ id: `n${k}`, createdAt: r.int(-2, 6) }, ...items];
    if (r.int(0, 2) === 0) items = items.filter((i) => i.id !== p.items.at(-1)?.id);
  }
  const many = Array.from({ length: 120 }, (_, i) => ({ id: `m${i}`, createdAt: i }));
  seen.push(m.page(many, { limit: r.int(90, 130) }).items.length);
  for (const bad of ["zz", "", ":a", "q:a"]) {
    try {
      seen.push(m.page(items, { limit: 2, after: bad }).items.length);
    } catch (e: any) {
      seen.push(`!${e.name}`);
    }
  }
  return seen;
};
