// Approves the pending gate of a durable run and is SIGKILLed the moment the
// given role is called, as if the machine died mid-fusion. The parent test
// (../crash-recovery.test.ts) then recovers the run. Nothing is cleaned up or
// finalized here on purpose: the database is left exactly as a real crash leaves it.
//
// Usage: bun run crash-step.ts <judge|synthesizer> <dir> <runId>
import { SmithersFusionsEngine } from "../../../src/engine";
import type { AgentLike } from "../../../src/types";

const [crashRole, dir, runId] = process.argv.slice(2);

const engine = new SmithersFusionsEngine({
  dir,
  agentFor: (model, role) =>
    ({
      supportsNativeStructuredOutput: true,
      async generate() {
        if (role === crashRole) {
          process.kill(process.pid, "SIGKILL");
          await new Promise(() => {}); // never answer
        }
        if (role === "panelist") return { output: { model, answer: `<before-crash answer ${model}>` } };
        return {
          output: {
            consensus: [],
            contradictions: [],
            uniqueInsights: [],
            blindSpots: [],
            recommendation: "<before-crash recommendation>",
            confidence: "high",
          },
        };
      },
    }) as AgentLike,
});

await engine.advance(runId!);
process.exit(0); // not reached: the parent asserts the process died by signal
