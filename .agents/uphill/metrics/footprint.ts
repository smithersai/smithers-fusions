import { Glob } from "bun";
import { appendFileSync, readFileSync } from "fs";

const out = process.env.UPHILL_METRICS;
if (!out) {
  console.error("UPHILL_METRICS is not set");
  process.exit(1);
}

const lines: string[] = [];
for (const file of [...new Glob("src/**/*.ts").scanSync(".")].sort()) {
  const text = readFileSync(file, "utf8");
  lines.push(`file-lines ${file} ${text.split("\n").length - (text.endsWith("\n") ? 1 : 0)}`);
}
appendFileSync(out, lines.join("\n") + "\n");
