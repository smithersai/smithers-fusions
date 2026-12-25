// Correct, but the cursor is JSON and the page is collected by repeated selection.
type Item = { id: string; createdAt: number };
const before = (a: Item, b: Item): boolean => (a.createdAt === b.createdAt ? a.id < b.id : a.createdAt > b.createdAt);
export function page(items: Item[], { limit, after }: { limit: number; after?: string }) {
  let last: Item | null = null;
  if (after !== undefined) {
    try {
      const [createdAt, id] = JSON.parse(after);
      if (typeof createdAt !== "number" || typeof id !== "string") throw new Error();
      last = { id, createdAt };
    } catch {
      throw new RangeError("bad cursor");
    }
  }
  const nextAfter = (x: Item | null): Item | null =>
    items.reduce<Item | null>((best, i) => ((x === null || before(x, i)) && (best === null || before(i, best)) ? i : best), null);
  const out: Item[] = [];
  let upcoming = nextAfter(last);
  while (upcoming && out.length < Math.max(1, Math.min(limit, 100))) {
    out.push(upcoming);
    upcoming = nextAfter(upcoming);
  }
  const end = out.at(-1);
  return { items: out, next: upcoming && end ? JSON.stringify([end.createdAt, end.id]) : null };
}
