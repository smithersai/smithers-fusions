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

// Smithers-backed tests drive a real durable workflow (Effect runtime + bun:sqlite
// + task scheduling) per fusion. That work is fast in isolation (~250ms) but is
// heavyweight enough that, under CPU contention — e.g. `bun test` running right
// after a `tsdown` build in `release`, or a loaded CI box — a single fusion can
// blow past Bun's 5s default per-test timeout and fail spuriously. The integration
// tests that already pass an explicit timeout never flake; the ones on the default
// do. Raise the default well above any real run so load spikes don't cause false
// failures, while still catching a genuine hang (which would exceed 30s).
setDefaultTimeout(30_000);
