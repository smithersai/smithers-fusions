import { Glob } from "bun";
import { appendFileSync, readFileSync } from "fs";

const out = process.env.UPHILL_METRICS;
if (!out) {
  console.error("UPHILL_METRICS is not set");
  process.exit(1);
}

const lines: string[] = [];
const q = (s: string) => JSON.stringify(s);

/** Blank comments and string contents so a word in prose never counts. */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
}

// 1. The safety audit linter is the source of truth for SAFETY.md.
const audit = Bun.spawnSync(["python3", "scripts/check-safety-audit.py"]);
const auditText = audit.stdout.toString().trim().split("\n")[0] ?? "";
lines.push(audit.exitCode === 0 ? "safety-audit SAFETY.md pass" : `safety-audit SAFETY.md fail note ${q(auditText)}`);

const files = [...new Glob("src/**/*.ts").scanSync(".")].sort();
for (const file of files) {
  const raw = readFileSync(file, "utf8");
  const code = codeOnly(raw);

  // 2. Suppression comments (searched in the raw text: they live in comments).
  const suppression = /@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable/.exec(raw);
  lines.push(suppression ? `ts-no-suppressions ${file} fail note ${q(suppression[0])}` : `ts-no-suppressions ${file} pass`);

  // 3. Imports of internal smithers subpackages.
  const internal = [...raw.matchAll(/from\s+"(@smithers-orchestrator\/[^"]+)"/g)].map((m) => m[1]!).filter((name) => name !== "@smithers-orchestrator/accounts");
  lines.push(internal.length > 0 ? `public-apis-only ${file} fail note ${q(internal.join(", "))}` : `public-apis-only ${file} pass`);

  // 4. `any` escapes.
  const escapes = (code.match(/\bas\s+any\b|:\s*any\b|<any>/g) ?? []).length;
  lines.push(`ts-any-escapes ${file} ${escapes}`);
}

appendFileSync(out, lines.join("\n") + "\n");
