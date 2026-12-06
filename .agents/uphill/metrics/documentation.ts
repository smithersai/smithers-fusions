import { appendFileSync, existsSync, readFileSync } from "fs";
import { dirname, join } from "path";

const out = process.env.UPHILL_METRICS;
if (!out) {
  console.error("UPHILL_METRICS is not set");
  process.exit(1);
}

const lines: string[] = [];
const q = (s: string) => JSON.stringify(s);

for (const file of ["README.md", "AGENTS.md", "SAFETY.md", "SKILL.md", "CHANGELOG.md", "bench/README.md"]) {
  if (!existsSync(file)) continue;
  // Drop fenced code blocks and inline code spans: `[x](y)` inside code is not a link.
  const text = readFileSync(file, "utf8")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]*`/g, "");
  const broken: string[] = [];
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1]!.split("#")[0]!;
    if (target === "" || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    if (!existsSync(join(dirname(file), target))) broken.push(target);
  }
  lines.push(broken.length > 0 ? `broken-links ${file} fail note ${q(broken.slice(0, 5).join(", "))}` : `broken-links ${file} pass`);
}
appendFileSync(out, lines.join("\n") + "\n");
