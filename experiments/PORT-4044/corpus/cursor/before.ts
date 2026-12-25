export type Item = { id: string; createdAt: number };
export function page(items: Item[], o: { limit: number; after?: string }) {
  const start = o.after ? Number(o.after) : 0;
  const sorted = [...items].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
  const end = start + o.limit;
  return { items: sorted.slice(start, end), next: end < sorted.length ? String(end) : null };
}
