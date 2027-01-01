/** Every single-edit mutant of a source file under a fixed operator list. */
const SWAPS: [RegExp, string[]][] = [
  [/(?<![<=>!-])<(?![<=])/g, ["<=", ">"]],
  [/<=/g, ["<"]],
  [/(?<![=>-])>(?![>=])/g, [">=", "<"]],
  [/>=/g, [">"]],
  [/===/g, ["!=="]],
  [/!==/g, ["==="]],
  [/&&/g, ["||"]],
  [/\|\|/g, ["&&"]],
  [/ \+ /g, [" - "]],
  [/ - /g, [" + "]],
  [/ \* /g, [" / "]],
  [/ \/ /g, [" * "]],
  [/ -= /g, [" += "]],
  [/ \+= /g, [" -= ", " = "]],
  [/\btrue\b/g, ["false"]],
  [/\bfalse\b/g, ["true"]],
  [/\bMath\.min\b/g, ["Math.max"]],
  [/\bMath\.max\b/g, ["Math.min"]],
  [/\bMath\.(ceil|round)\b/g, ["Math.floor"]],
  [/(?<![\w."])\d+(?![\w."])/g, ["0", "1", "2"]],
  [/\bawait /g, [""]],
];

export function mutantsOf(source: string): { name: string; source: string }[] {
  const compile = (text: string): string | undefined => {
    try {
      return new Bun.Transpiler({ loader: "ts" }).transformSync(text);
    } catch {
      return undefined;
    }
  };
  const seen = new Set([compile(source)]);
  const out: { name: string; source: string }[] = [];
  const add = (at: number, length: number, to: string, label: string): void => {
    const text = source.slice(0, at) + to + source.slice(at + length);
    const js = compile(text);
    // Unparseable, type-only and duplicate edits are not distinct programs.
    if (js === undefined || seen.has(js)) return;
    seen.add(js);
    out.push({ name: `L${source.slice(0, at).split("\n").length} ${label}`, source: text });
  };
  for (const [pattern, replacements] of SWAPS) {
    for (const m of source.matchAll(pattern)) {
      for (const to of replacements) if (to !== m[0]) add(m.index, m[0].length, to, `${m[0].trim()} -> ${to.trim() || "(removed)"}`);
    }
  }
  // Drop one single-line statement.
  for (const m of source.matchAll(/^ +(?!const |let |return \{$|try|do )[^\n{}]*;$/gm)) add(m.index, m[0].length, "", `dropped "${m[0].trim()}"`);
  return out;
}
