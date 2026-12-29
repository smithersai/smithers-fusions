# smithers-fusions

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Ask several models the same question and combine their strongest answers.</strong></p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#programmatic-api">Programmatic API</a>
</p>

## Overview

Run a fusion locally through the CLI or TypeScript library using your existing coding-agent subscriptions. Each model answers the same prompt. A judge identifies gaps in the responses, and a final model combines them into one answer. The coding loop uses a fusion for each plan, implementation, review and fix. The review verdict determines whether another fix is needed.

Built on [smithers](https://smithers.sh) (durable workflow runtime) and
[incur](https://github.com/wevm/incur) (CLI, skill, and MCP framework).

## Contents

- [What is a fusion?](#what-is-a-fusion)
- [Install](#install)
- [Quickstart](#quickstart)
- [For humans: install the skill, then ask your agent](#for-humans-install-the-skill-then-ask-your-agent)
- [For agents: the command reference](#for-agents-the-command-reference)
- [Configuration](#configuration)
- [Programmatic API](#programmatic-api)
- [How it works](#how-it-works)
- [Verification, testing, safety audit and benchmarks](#verification-testing-safety-audit-and-benchmarks)
- [How `smithers-fusions` fits in the Smithers stack](#how-smithers-fusions-fits-in-the-smithers-stack)

## What is a fusion?

One model is one opinion. A **fusion** is many, reconciled:

1. **Panel** — your prompt goes to several models in parallel.
2. **Judge** — one model reads every response and maps the consensus, contradictions,
   unique insights, and blind spots.
3. **Synthesize** — a synthesizer writes one answer grounded in that analysis.

One model can be confidently wrong. A disagreeing panel surfaces the risk; the judge and
synthesizer turn it into a better answer than any single model gave.

The pattern comes from [OpenRouter's research](https://openrouter.ai/blog/announcements/fusion-beats-frontier/):
a panel + judge can outscore any single frontier model, and a measurable part of the lift is
the synthesis step itself. smithers-fusions runs that pattern locally, on the coding agents
you already have.

## Install

Runs on [Bun](https://bun.sh) `>= 1.3.0` (the durable engine uses `bun:sqlite`).

```sh
bun add smithers-fusions
```

Run the examples from that project. `bun run` resolves the locally installed
`smithers-fusions` executable.

It is not a hosted router and needs no special API key. By default it fuses the
coding-agent subscriptions you already run — Claude Code, Codex, Gemini — through
[smithers](https://smithers.sh) agents. Log in to the harnesses you want on the panel:

```sh
claude   # Claude Code
codex    # OpenAI / Codex
gemini   # Google / Gemini
```

Subscription harnesses need no per-call key. For a direct API model, set that provider's
key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …).

## Quickstart

### One-shot fusion

Fan one prompt across a panel, judge the answers, synthesize one:

```sh
bun run smithers-fusions fuse "What's the safest way to add idempotency keys to this endpoint?" \
  --panel "claude-code,codex,gemini" --judge "claude-code"
# → synthesized answer + the judge's consensus/contradictions/blind-spots + each panelist
```

Add `--json` for structured output. With no `--panel` / `--judge`, your registered
subscriptions are used.

### The coding loop

Each phase is a fusion, and each phase is a separate command the driving agent runs one at
a time:

```
plan ──▶◇   implement ──▶◇   review ──▶◇
                                  │
                        lgtm? ─no─▶ fix ──▶◇ ──▶ (back to review, max 16 rounds)
                        yes──▶ done   ·   16 rounds without lgtm ──▶ exhausted
◇ = an approval gate the agent clears by calling the next command.
```

Plan with a fusion. Implement with a fusion. Review with a fusion.
The synthesizer weighs the panel answers and the judge's analysis, then writes the
review verdict. It can return `lgtm: true` even when a panelist disagrees. Once the
review gate is approved, that verdict ends the run. A negative verdict leads to
a fix and another review. After 16 unsuccessful rounds the run ends as
`exhausted` with the last fix unreviewed.

By default the judge also serves as the synthesizer. The same model can therefore
write both the implementation guidance and the verdict.

The loop is one durable smithers run with `<Approval>` gates between phases, so a crash,
restart, or day-later resume picks up where it left off.

## For humans: install the skill, then ask your agent

You don't run fusions by hand. Give your coding agent the skill or the MCP server once,
then ask in plain English. The agent drives the loop for you.

| You want | Run | The agent gets |
| --- | --- | --- |
| The skill, any agent | `npx skills add smithersai/smithers-fusions` | [`skills/smithers-fusions/SKILL.md`](skills/smithers-fusions/SKILL.md): when to fuse, the loop and the rules |
| The skill, from the installed CLI | `smithers-fusions skills add` | The same skill plus one generated skill per command, in each detected agent's skills directory |
| The MCP server | `smithers-fusions mcp add` | Nine tools: `plan`, `implement`, `review`, `fix`, `resume`, `reject`, `status`, `result`, `fuse` |

The skill and the MCP server both need the CLI on `PATH`, and the CLI needs
[Bun](https://bun.sh): `bun add -g smithers-fusions`.

### Use it purely as a skill

```sh
npx skills add smithersai/smithers-fusions   # Claude Code, Codex, Cursor, opencode, Antigravity, …
bun run smithers-fusions skills add                  # or let the CLI install it, with one skill per command
```

The skill teaches the agent to call one `smithers-fusions` command per step in a shell.
Nothing runs in the background and no server is registered.

### Use it purely as an MCP server

`smithers-fusions --mcp` serves the same nine commands as tools over stdio. Register it
with every agent the CLI detects, or with one:

```sh
bun run smithers-fusions mcp add
bun run smithers-fusions mcp add --agent claude-code
```

Or configure the client yourself:

- **Claude Code**

  ```sh
  claude mcp add smithers-fusions -- smithers-fusions --mcp
  ```

- **Codex** (`~/.codex/config.toml`)

  ```toml
  [mcp_servers.smithers-fusions]
  command = "smithers-fusions"
  args = ["--mcp"]
  ```

- **Cursor** (`.cursor/mcp.json`), **Antigravity** (`mcp_config.json`) and other JSON clients

  ```json
  {
    "mcpServers": {
      "smithers-fusions": { "command": "smithers-fusions", "args": ["--mcp"] }
    }
  }
  ```

Without a global install, use `"command": "bunx"` with `"args": ["smithers-fusions", "--mcp"]`.
A fusion calls every panelist, so one tool call can run for minutes; raise the client's
tool timeout if it cuts calls short.

### Then prompt your agent

> "Use smithers-fusions to plan and implement rate limiting and audit logging, and keep
> reviewing with a fusion until the verdict is LGTM or the review budget runs out."

> "Ask a fusion for the safest way to add idempotency keys to this endpoint."

The agent runs the commands, applies the edits, and loops review → fix. You stay in control
by approving its changes. You never touch the CLI.

## For agents: the command reference

> Run **one command per step**. `plan` creates a durable run and returns its session ID.
> Use `--session` for later steps. When the CLI suggests a command, follow it.
> Successful `fuse`, `status`, `result` and `reject` responses omit the `cta` field.

### One-shot fusion

```sh
bun run smithers-fusions fuse "Compare optimistic vs pessimistic locking for this workload"
# → synthesized answer + the judge's consensus/contradictions/blind-spots + each panelist
```

Add `--json` for structured output; `--panel "a,b,c"` / `--judge "id"` to choose agents.

### The coding loop

```sh
# 1. PLAN — a fusion drafts the plan and opens a durable run
bun run smithers-fusions plan "add rate limiting and audit logging"
# → { session: "sf-…", phase: "plan", plan: { steps, risks, files }, cta: { … } }

# 2. IMPLEMENT — approve the plan; a fusion synthesizes the implementation (you apply it)
bun run smithers-fusions implement --session sf-…

# 3. REVIEW — a fusion reviews the work and returns a verdict
bun run smithers-fusions review --session sf-…
# → lgtm: false → CTA: fix     |     lgtm: true → done

# 4. FIX — a fusion synthesizes fixes for the issues (you apply them)
bun run smithers-fusions fix --session sf-…

# 5. REVIEW again until LGTM or the 16-round limit
bun run smithers-fusions review --session sf-…
# → lgtm: true ✅   |   16 rounds without lgtm → phase: "exhausted" (lgtm: false)
```

### Inspect, resume, or abandon

```sh
bun run smithers-fusions status --session sf-…   # phase, iteration, lgtm, pending gate
bun run smithers-fusions result --session sf-…   # the current phase's synthesized output
bun run smithers-fusions resume --session sf-…   # recover a run interrupted mid-step (crash recovery)
bun run smithers-fusions reject --session sf-…   # deny the pending gate and stop the run
```

Use `status` or `result` to inspect a session without advancing it. If a process stops
during a fusion or just after a gate decision, use `resume` to continue the interrupted
step. A phase command that detects the interruption also points you to `resume`.

Check `status --session sf-… --json` before acting on a verdict. When `terminal` is true,
no gate accepts a decision. A failed or cancelled run requires a new session. Use
`result` to inspect the status and any current synthesis. If `hasOutput` is false,
`result` returns `output: null`. This also applies to older sessions with no synthesis
for the current phase. No database migration is needed.

For a saved run, the CLI and engine omit the storage fields `runId`, `nodeId`,
`iteration` and `__smithersProvenanceSeq` from the top level of `output`.
Nested user data keeps its original keys and values, including strings that look like JSON.

### Operating rules

- **One command per step.** Plan, then stop. Implement, then stop. The run carries state.
- **You make the edits.** `implement` and `fix` return guidance, not file writes — apply
  the changes, then call the next command.
- **Check the review verdict.** Apply the suggested fix before requesting the
  next review. If all 16 reviews return `lgtm: false`, inspect the final fix
  yourself. The run ends in the `exhausted` phase.
- **Read the suggested command.** After a successful review, use `result` to inspect the output.
- **Widen the panel for hard problems** with `--panel` / `--judge`.

## Configuration

| Flag / env | Purpose |
| --- | --- |
| `--panel "a,b,c"` | Comma-separated smithers agent ids for the panel |
| `--judge "id"` | Agent that judges + synthesizes |
| `--session "id"` | Target an existing durable run (pin an id on `plan`) |
| `SMITHERS_FUSIONS_DIR` | Where durable runs are stored (default `.smithers-fusions/`) |

Panel/judge values are **smithers agent ids** — by default a registered subscription
harness, named by account label (`codex-1`) or provider (`claude-code`, `codex`, `gemini`,
`kimi`, `antigravity`), optionally with a model (`codex:gpt-5.5`). Run `smithers agents add` to register one. With
no `--panel`, your registered subscriptions are used; they're persisted in the run on
`plan`, so every resume rebuilds the identical pipeline.

Prefer a hosted backend? smithers-fusions is a local alternative to a router, but the CLI
still supports them as opt-in ids:

| Id form | Backend | Auth |
| --- | --- | --- |
| `openrouter:anthropic/claude-opus-4.8` | OpenRouter | `OPENROUTER_API_KEY` |
| `compat:llama3` | any OpenAI-compatible endpoint (Ollama, vLLM, gateway) | `OPENAI_BASE_URL` + `OPENAI_API_KEY` |
| `openai:gpt-5.5` / `anthropic:claude-opus-4.8` | native provider SDK | `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` |

You can also pass a constructed smithers agent (`new ClaudeCodeAgent(…)`,
`new OpenAIAgent({ baseURL, apiKey, model })`) straight into `panel` / `judge`.

## Programmatic API

```ts
import {
  FusionError,
  NoModelsError,
  runFusion,
  SmithersFusionsEngine,
} from "smithers-fusions";

// one-shot fusion: fan a prompt across a panel, judge, synthesize
try {
  const r = await runFusion({
    prompt: "What's the safest way to add idempotency keys to this endpoint?",
    panel: ["claude-code", "codex", "gemini"],
    judge: "claude-code",
  });
  console.log(r.answer); // synthesized answer
  console.log(r.judgment); // consensus / contradictions / blind spots
  console.log(r.panel); // valid panel responses
  for (const warning of r.warnings ?? []) console.warn(warning);
} catch (err) {
  if (err instanceof NoModelsError) {
    // No registered smithers accounts and no explicit --panel / --judge
  } else if (err instanceof FusionError) {
    // Run completed without a schema-valid synthesized output
  }
  throw err;
}

// the durable coding loop, advanced one phase at a time
const engine = new SmithersFusionsEngine();
const planned = await engine.start("add rate limiting", { panel: ["claude-code", "codex"], judge: "gemini" });
const implemented = await engine.advance(planned.runId); // approve the plan gate → implement
const reviewed = await engine.advance(implemented.runId); // → review verdict (reviewed.lgtm)
if (reviewed.needsResume) {
  await engine.resume(reviewed.runId); // recover a run interrupted mid-step
}
```

Use `fuse()` for direct `PanelMember` control or `fuseWith()` to validate the synthesized output against your own Zod v4 schema.

The one-shot CLI and library results include `warnings` when some panel responses
were unavailable or invalid, or the judge fell back to an empty judgment. Check
these warnings before relying on apparent agreement. They contain no prompts,
model names or raw validation errors.

A missing or invalid synthesis raises `FusionError`. By default the temporary
database and workflow logs are removed. To investigate, rerun `fuse()` or
`fuseWith()` with `cleanup: false` and a new `dbPath` in a private directory.
Inspect `<dbPath>.logs` locally. Remove that directory and the database and its
sidecar files after debugging, since they may contain prompts and responses.

## How it works

- **Each phase is a fusion:** a smithers `Parallel` fan-out of panelist tasks → a judge task
  → a synthesizer task. Every output is validated by a Zod schema.
- **The loop is one durable Smithers run** with `<Approval>` gates between phases.
  `plan` saves the panel and judge. A phase command can reach the next gate or
  finish the run. A review with `lgtm: true` clears its own gate and finishes.
  `reject` denies a pending gate and stops the run.
- **Models are smithers agents** — your subscription harnesses or any model smithers
  supports — chosen with `--panel` / `--judge`. No hosted router, no special key.
- **CLI, skill, and MCP packaging come from [incur](https://github.com/wevm/incur):**
  token-efficient output, on-demand skill loading, built-in MCP.

## Verification, testing, safety audit and benchmarks

The decision logic that can strand a run, bill the wrong backend or return unvalidated
model output is proved, pinned to the source, fuzzed and audited. One command runs every
gate:

```sh
bash scripts/verify-all.sh --mutations   # needs bun, python3, z3, lean (elan)
```

Every number below is copied from one run of that command in a 4-vCPU Linux container
(bun 1.4.4, Lean 4.35.0, Z3 4.8.12) on 2026-12-06. All 20 gates passed.

| Layer | What it checks | Measured |
| --- | --- | --- |
| **Lean 4** ([`verify/lean`](verify/lean)) | The phase deriver, model routing, panel/judge defaults and call budgets, as models proved for every input: `done` implies LGTM, a spent budget is never success, approve always moves past the gate, deny always stops, no key-billed backend without an explicit `<provider>:<model>`. | 4 proof modules, **75 theorems**, 0 `sorry`, 0 `axiom`, 0 warnings; 46 headline theorems pass the `#audit_proof` axiom audit |
| **Lean↔TS differential** ([`verify/diff`](verify/diff)) | The production TypeScript and the proved Lean model (`fusions-lean-ref`) answer identically on random inputs. This is what ties the theorems to the shipped code. | **420,000 vectors**, 0 mismatches |
| **SMT-LIB2 on Z3** ([`verify/smt`](verify/smt)) | The engine against the pipeline it drives, with the 16-iteration review loop fully unrolled: the pending gate is always rendered and undecided, `needsResume` always has a task to run, terminal means nothing is left. Plus routing, budgets, the SQL table-name guard and the schema fail-fast wrapper. | **24 proofs** + 13 vacuity checks, 37/37 solved |
| **Source pins** ([`model_pins.json`](verify/smt/model_pins.json)) | Each SMT model cites the exact source span it transcribes. Editing that span fails CI until the model is re-reviewed. | **26 pinned spans** |
| **Property fuzzing** ([`test/fuzz`](test/fuzz)) | Hostile CLI argv, mangled and adversarial JSON, hostile model specs, SQL-boundary input, random walks of the durable run, and a real smithers fusion with misbehaving agents. | 6 targets, **186,040 inputs**, 15,734,314 property checks, 0 failures |
| **Tests** (`bun test`) | Unit tests with stub agents and integration tests on the real smithers runtime, including across separate OS processes. | **179 pass**, 0 fail |
| **Safety audit** ([`SAFETY.md`](SAFETY.md)) | Every file write, SQLite call, env read, API-key use, agent construction, type escape and swallowed error in `src/`, each with a proof tier and an argument. [`check-safety-audit.py`](scripts/check-safety-audit.py) fails on any drift. | **40 scopes**, 95 operations, 0 drift |
| **Fail-closed checks** | The gates are themselves tested: a mutated pin, source drift, a hand-edited proof, a false claim, a deriver bug, a routing bug, an unaudited operation and a wrong benchmark answer must each be rejected. | **9 of 9** mutations rejected |

Building these found and fixed eight defects, listed in [`SAFETY.md`](SAFETY.md#3-findings-and-remediations).
The largest: `fuse()` returned an empty judgment for every fusion.

What the proofs do not cover: they are proofs about models of the code, connected to the
code by pins and differential fuzzing, not a proof of the TypeScript itself. Object-form
model specs and the JSON coercer are fuzzed, not proved. The call and time budgets assume
smithers honors `retries` and `timeoutMs`.

### Benchmarks

`bun bench/run.ts` refuses to print a timing unless every benchmarked function agrees
with an independent reference on its whole corpus (12,042 comparisons, 0 mismatches,
tolerance 0). Samples are interleaved across benchmarks; 30 warm rounds.

| Benchmark | Cold | Median | p95 | p99 | IQR |
| --- | ---: | ---: | ---: | ---: | ---: |
| `deriveStateFromOutputs`, all 16 iterations spent | 39.65 µs | 28.89 µs | 35.54 µs | 37.76 µs | 3.89 µs |
| `resolveModelSpec`, mixed string specs | 410.9 ns | 302.8 ns | 348.6 ns | 448.9 ns | 38.3 ns |
| `assignPanelIds`, 8 colliding ids | 1.33 µs | 1.12 µs | 1.45 µs | 1.67 µs | 245.2 ns |
| `tableNameFor`, camelCase keys | 535.0 ns | 436.8 ns | 554.1 ns | 591.0 ns | 94.7 ns |
| `coerceToSchema`, already valid | 1.93 µs | 537.5 ns | 656.6 ns | 681.6 ns | 86.0 ns |
| `coerceToSchema`, double-encoded answer | 2.83 µs | 1.47 µs | 1.96 µs | 3.75 µs | 225.9 ns |
| `coerceToSchema`, judgment with JSON-string fields | 15.85 µs | 15.80 µs | 18.73 µs | 19.56 µs | 2.34 µs |
| `fuse`, 3 stub panelists on the real smithers runtime | 608.86 ms | 269.76 ms | 277.99 ms | 280.21 ms | 4.75 ms |

The `fuse` row is orchestration overhead only (stub agents answer instantly): about
270 ms per fusion on top of the model calls. Method and caveats: [`bench/README.md`](bench/README.md).

## How `smithers-fusions` fits in the Smithers stack

`smithers-fusions` works standalone as a local CLI, agent skill, or TypeScript library, and packages a durable multi-model workflow pattern directly on top of the [Smithers ecosystem](https://smithers.sh):

| Package | Role | Connection to `smithers-fusions` |
| --- | --- | --- |
| **[Smithers](https://smithers.sh)** ([`smithersai/smithers`](https://github.com/smithersai/smithers)) | Durable TypeScript and [VibeLang](https://vibelang.sh) workflow engine (`smithers-orchestrator`, `@smithers-orchestrator/accounts`) | Powers every fusion (`Parallel` panel fan-out, `<Approval>` gates, SQLite run durability, and subscription account resolution) under the hood. |
| **[`incur`](https://github.com/wevm/incur)** | Typed CLI, skill, and MCP framework | Exposes `plan`, `implement`, `review`, `fix`, `resume`, `reject`, `status`, `result`, and `fuse` as CLI commands, an installable skill (`skills add`), and an MCP server (`mcp add`). |
| **[`smithers-webui`](https://github.com/smithersai/webui)** | Ephemeral React + MDX browser UI skill and CLI | Companion `incur` agent tool for rendering fusion plans, risk tables, and approval gates in a browser window. |
| **[`zmux`](https://github.com/smithersai/zmux)**, **[`claude-p`](https://github.com/smithersai/claude-p)**, & **[`dangerouslyusebrowser`](https://github.com/smithersai/dangerouslyusebrowser)** | Agent-runtime primitives (PTY multiplexing, headless Claude Code, native Chromium) | Lower-level terminal and browser runtimes in the same Smithers tool layer that driving agents use while executing fusion guidance. |

## License

MIT

## Tested behavior

The [fusion integration tests](test/integration/fuse.dataflow.test.ts) use stub agents to check that the judge receives all panel answers and that the synthesizer receives both the answers and the judgment. The [engine tests](test/unit/engine.test.ts) check phase selection from persisted outputs. The [structured output tests](test/integration/fuse-with.test.ts) check that a field transform is applied once. A string such as `"007"` transformed with `Number` comes back as the number `7`. No live model is needed.

The [coercion tests](test/unit/coerce.test.ts) cover a payload whose answer contains
another complete JSON response. A sibling field set to `false` or `0` carries data,
so the outer response stays intact regardless of field order.
When a schema asks for a string, `{"x":1}` stays text. If another field expects an
array but receives the string `["y"]`, the coercer can decode that field while
preserving the text in the first one.

A saved denial ends the run even if the process stops before recording its final
status. On reopening, the engine reports the stopped phase as finished and keeps
any recorded `failed` or `cancelled` status. Reopening a denied run never asks for
another decision.

The [offline CLI tests](test/unit/cli-offline.test.ts) check argument handling,
JSON output and navigation through a named session. The [CLI command tests](test/unit/cli.test.ts)
check how commands advance or resume a run, suggest the next command and report
errors such as `NO_MODELS` and `FUSION_FAILED`.

Run the linked tests from the repository root after installing dependencies.

```sh
bun test test/unit/cli-offline.test.ts test/unit/cli.test.ts test/unit/coerce.test.ts test/unit/engine.test.ts test/integration/fuse-with.test.ts test/integration/fuse.dataflow.test.ts
```

If you change a linked test, update this page in the same change. [How Smithers checks the links](https://github.com/smithersai/action/blob/2c1ef951d3fdb397325333f7c3a26429e5a315af/docs/impact.md)
