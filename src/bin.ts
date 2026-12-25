#!/usr/bin/env bun
import { closeSingleRunnerRuntime } from "smithers-orchestrator";
import cli from "./cli";

// incur decides human- vs machine-formatted output from `process.stdout.isTTY`
// and does NOT let an explicit `--json` override it: in a real terminal `--json`
// would otherwise emit human text (or truncated JSON), breaking any agent or
// script that captures the output. When a machine format is explicitly asked
// for, drop the TTY flag so incur emits clean JSON wherever it runs.
const argv = process.argv.slice(2);
const wantsJson =
  argv.includes("--json") ||
  argv.includes("--format=json") ||
  argv.some((a, i) => a === "--format" && argv[i + 1] === "json");
if (wantsJson) {
  Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
}

// With `--mcp`, serve() resolves once the server listens and commands run later,
// so keep track of the calls in flight.
const mcp = argv.includes("--mcp");
const calls = new Set<Promise<void>>();
if (mcp) {
  cli.use(async (_c, next) => {
    const call = next();
    calls.add(call);
    await call.finally(() => calls.delete(call));
  });
}

await cli.serve();

if (mcp) {
  // The client hanging up ends the server, but a call it already made still runs to
  // the end: stopping between a gate's approval and the next fusion strands the run.
  await new Promise((hungUp) => process.stdin.once("end", hungUp).once("close", hungUp));
  await Promise.allSettled(calls);
}

// Running a workflow starts smithers' process-local task runtime, whose repeating
// background fibers keep the event loop alive forever, and incur exits only on
// failure: every successful fusion command printed its result and never returned.
// The process that owns the runtime must close it. Closing it, unlike
// process.exit(), also lets piped output drain first.
await closeSingleRunnerRuntime();
