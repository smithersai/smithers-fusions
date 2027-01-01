// Correct, but one anchored expression with an optional group per unit.
const N = "(\\d+(?:\\.\\d+)?)";
const WHOLE = new RegExp(`^(-?)(?:${N}d)?(?:${N}h)?(?:${N}m(?!s))?(?:${N}s)?(?:${N}ms)?$`);
export function parseDuration(text: string): number {
  const m = WHOLE.exec(text);
  if (!m || m.slice(2).every((part) => part === undefined)) throw new RangeError(`not a duration: ${text}`);
  const [d, h, min, s, ms] = m.slice(2).map((part) => Number(part ?? 0)) as [number, number, number, number, number];
  const total = d * 86400000 + h * 3600000 + min * 60000 + s * 1000 + ms;
  return Math.round(m[1] ? -total : total);
}
