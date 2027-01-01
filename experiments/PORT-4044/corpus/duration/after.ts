const UNITS: [string, number][] = [["d", 86400000], ["h", 3600000], ["m", 60000], ["s", 1000], ["ms", 1]];
export function parseDuration(text: string): number {
  const negative = text.startsWith("-");
  let rest = negative ? text.slice(1) : text;
  let next = 0;
  let total = 0;
  do {
    const match = /^(\d+(?:\.\d+)?)(ms|[dhms])/.exec(rest);
    if (!match) throw new RangeError(`bad duration: ${text}`);
    const index = UNITS.findIndex(([name]) => name === match[2]);
    if (index < next) throw new RangeError(`unit out of order: ${text}`);
    total += Number(match[1]) * UNITS[index]![1];
    next = index + 1;
    rest = rest.slice(match[0].length);
  } while (rest !== "");
  return Math.round(negative ? -total : total);
}
