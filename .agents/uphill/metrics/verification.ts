import { Glob } from "bun";
import { appendFileSync, existsSync, readFileSync } from "fs";

const out = process.env.UPHILL_METRICS;
if (!out) {
  console.error("UPHILL_METRICS is not set");
  process.exit(1);
}

const lines: string[] = [];
const q = (s: string) => JSON.stringify(s);

function stripLeanBlockComments(src: string): string {
  // Strip nested Lean 4 `/- ... -/` block comments while preserving line numbers.
  let result = "";
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    const next = src[i + 1];
    if (ch === "/" && next === "-") {
      depth++;
      result += "  ";
      i++;
      continue;
    }
    if (depth > 0 && ch === "-" && next === "/") {
      depth--;
      result += "  ";
      i++;
      continue;
    }
    result += depth > 0 ? (ch === "\n" ? "\n" : " ") : ch;
  }
  return result;
}

// 1. Lean 4 proofs in verify/lean/
const leanFiles = [...new Glob("verify/lean/**/*.lean").scanSync(".")].filter((f) => !f.includes("/.lake/")).sort();
let theorems = 0;
for (const file of leanFiles) {
  const fileLines = stripLeanBlockComments(readFileSync(file, "utf8")).split("\n");
  let hit: string | null = null;
  for (let i = 0; i < fileLines.length; i++) {
    const code = fileLines[i]!.replace(/--.*$/, "").replace(/"(?:\\.|[^"\\])*"/g, '""');
    if (/^\s*(?:theorem|lemma)\s+/.test(code)) theorems++;
    if (!hit && /\bsorry\b/.test(code)) hit = `line ${i + 1}: unproved sorry in Lean proof`;
    else if (!hit && /^\s*axiom\s+/.test(code)) hit = `line ${i + 1}: axiom declaration in Lean proof`;
  }
  lines.push(hit ? `lean-no-sorry ${file} fail note ${q(hit)}` : `lean-no-sorry ${file} pass`);
}
lines.push(`lean-theorems ${theorems}`);

// 2. SMT-LIB2 proofs (the vacuity/ companions are not counted) and source pins.
lines.push(`smt-proofs ${[...new Glob("verify/smt/proofs/*.smt2").scanSync(".")].length}`);
const pins = JSON.parse(readFileSync("verify/smt/model_pins.json", "utf8")) as Record<string, string>;
lines.push(`smt-source-pins ${Object.keys(pins).length}`);

// 3. Fuzz targets.
lines.push(`fuzz-targets ${[...new Glob("test/fuzz/*.fuzz.ts").scanSync(".")].length}`);

// 4. Unit-test coverage: src/<name>.ts <-> test/unit/<name>.test.ts (prompt builders share prompts.test.ts).
const modules = [...new Glob("src/**/*.ts").scanSync(".")].filter((f) => !/\/(?:index|bin|types|errors)\.ts$/.test(f)).sort();
let covered = 0;
for (const file of modules) {
  const name = file.startsWith("src/prompts/") ? "prompts" : file.replace(/^src\//, "").replace(/\.ts$/, "");
  if (existsSync(`test/unit/${name}.test.ts`) || existsSync(`test/integration/${name}.test.ts`)) covered++;
}
lines.push(`unit-test-coverage ${modules.length > 0 ? Math.round((covered * 1000) / modules.length) / 10 : 0}`);

appendFileSync(out, lines.join("\n") + "\n");
