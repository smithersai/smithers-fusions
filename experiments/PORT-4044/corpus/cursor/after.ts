export type Item = { id: string; createdAt: number };
const order = (a: Item, b: Item): number => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function decode(text: string): Item {
  const at = text.indexOf(":");
  const createdAt = Number(text.slice(0, at));
  if (at < 1 || !Number.isFinite(createdAt)) throw new RangeError("malformed cursor");
  return { id: text.slice(at + 1), createdAt };
}
export function page(items: Item[], o: { limit: number; after?: string }) {
  const limit = Math.min(100, Math.max(1, o.limit));
  const cursor = o.after === undefined ? null : decode(o.after);
  const rest = [...items].sort(order).filter((item) => cursor === null || order(item, cursor) > 0);
  const shown = rest.slice(0, limit);
  const last = shown[shown.length - 1];
  return { items: shown, next: last && rest.length > limit ? `${last.createdAt}:${last.id}` : null };
}
