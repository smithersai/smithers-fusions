const UNIT: Record<string, number> = { d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1 };
export function parseDuration(text: string): number {
  const match = /^(\d+)(ms|[dhms])$/.exec(text);
  if (!match) throw new RangeError(`bad duration: ${text}`);
  return Number(match[1]) * UNIT[match[2]!]!;
}
