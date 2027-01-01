// bun experiments/PORT-4044/demo.ts 2>&1 >/dev/null     (smithers logs to stdout)
// One task, four states of the user's code, the original loop and the alternative.
import { join } from "node:path";
import { SmithersFusionsEngine } from "../../src/engine";
import type { AgentFor } from "../../src/pipeline";
import { loadPanel, readCorpus, stubAgents, workDir, writeTree } from "./bench/stubs";
import { evidenceAgentFor } from "./src/agents";

const root = workDir("demo");
const after = readCorpus("limiter", "after.ts");
const baseDir = writeTree(join(root, "base"), "limiter", readCorpus("limiter", "before.ts"));
const stubs = stubAgents([], { panel: await loadPanel("limiter") });
const review = async (label: string, agentFor: AgentFor) => {
  const engine = new SmithersFusionsEngine({ dir: join(root, label), agentFor });
  const { runId } = await engine.start(readCorpus("limiter", "task.txt"), { panel: ["p0", "p1", "p2"], judge: "judge" });
  await engine.advance(runId);
  return engine.advance(runId);
};
const states = Object.entries({
  "the change, done right": after,
  "you forgot to apply it": readCorpus("limiter", "before.ts"),
  "refusals still spend tokens": after.replace("return { ok: false, retryAfterMs: Math", "b.tokens -= n;\n      return { ok: false, retryAfterMs: Math"),
  "retryAfterMs rounded down": after.replace("Math.ceil", "Math.floor"),
});
for (const [i, [name, source]] of states.entries()) {
  const treeDir = writeTree(join(root, `tree-${i}`), "limiter", source);
  const a = await review(`a${i}`, stubs);
  const c = await review(`c${i}`, evidenceAgentFor(stubs, { baseDir, treeDir, scratchDir: join(root, `s${i}`) }));
  console.error(`\n${name}\n  today:    lgtm=${a.lgtm}\n  evidence: lgtm=${c.lgtm}`);
  for (const issue of (c.output as { issues: { description: string }[] }).issues.slice(0, 2)) console.error(`    ${issue.description}`);
}
process.exit(0);
