// Dies by SIGKILL inside `engine.advance()`, after the gate decision commits and
// before the next step runs: the resumed run first renders the workflow, and
// rendering resolves an agent.
//
// Usage: bun run decision-crash-step.ts <dir> <runId> <approve|deny>
import { SmithersFusionsEngine } from "../../../src/engine";

const [dir, runId, decision] = process.argv.slice(2);
const agentFor = () => {
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable: the process was killed");
};
await new SmithersFusionsEngine({ dir, agentFor }).advance(runId!, decision as "approve" | "deny");
