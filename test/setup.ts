import { setDefaultTimeout } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Hermetic account registry. `defaultPanel()`/`defaultJudge()` read the smithers
// account registry under SMITHERS_HOME (default `~/.smithers`). Without this, a
// test that omits `--panel`/`--judge` passes on a machine with registered
// subscriptions and fails with NO_MODELS on a clean one (CI). Point every test
// process at an empty throwaway home; tests that need accounts build their own
// fixture home and pass it as `env`.
process.env.SMITHERS_HOME = mkdtempSync(join(tmpdir(), "smithers-fusions-test-home-"));

// Bun 1.4.5 resets the default between files, even with a global preload.
// Call this before declaring tests in each suite that runs durable workflows.
// Tests with their own explicit deadlines still use those limits.
export function useWorkflowTimeout() {
  setDefaultTimeout(30_000);
}
