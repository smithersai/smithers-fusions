# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Fixed

- Failed and cancelled sessions no longer offer gate decisions or acknowledge a stranded LGTM. `status` includes `terminal` and `hasOutput`. `result` includes the run status and shows null when the current phase has no output.
- One-shot fusions report missing or invalid panel responses and fallback judgments through optional `warnings`. Synthesis errors explain how to retain diagnostics.

- Suggested commands keep session names with spaces and apostrophes together throughout the review loop.
- Both copies of the agent skill explain that `result` shows the current phase output.

## 0.1.2 - 2026-12-26

### Fixed

- Correct a model name and retry planning with the same session ID. A setup error no longer creates a database, and looking up a missing run leaves the ID available.
- Failed plans and failed review acknowledgements report the error. After the last fix, review reports an exhausted budget and points to the final result.
- Panelists, judges and synthesizers receive the output instructions for their role. Custom syntheses use the requested schema.
- Preserve optional nested objects, literal JSON text and additional fields in loose schemas. Strict outputs no longer include workflow metadata.
- Reject blank OpenRouter and compatible endpoint overrides before starting a request.

- A process killed after a gate decision was saved but before the next step started left the run stuck for good. `status` still showed the gate as pending, `resume` did nothing, and `implement`, `review`, `fix` and `reject` failed with `Node plan-gate is not waiting for approval`. Such a run now reports `needsResume`, and `resume` carries out the saved approval or denial.
- Every successful command that ran a fusion (`plan`, `implement`, `review`, `fix`, `resume`, `reject`, `fuse`) printed its result and then never exited, so the calling agent's shell blocked until its own timeout. A `--mcp` server that had run a fusion likewise outlived its client. The CLI now closes smithers' task runtime when it is done; an MCP server first finishes the calls it already accepted.

## 0.1.1 - 2026-12-18

### Changed

- Update the Smithers runtime and accounts packages to 0.32.0. Use the matching Effect runtime and Node adapter so fresh installs can load the CLI.
- Follow the current account registry for panel defaults and judge selection. Gemini remains available through a direct model ID or a registered Gemini API account.
- Build with TypeScript 7 and tsdown, preserving the existing CLI, module and type declaration paths.

### Added

- `skills/smithers-fusions/SKILL.md`, so `npx skills add smithersai/smithers-fusions` installs the skill without the CLI. A test holds it byte-identical to the root `SKILL.md`.
- README sections for using the package purely as a skill or purely as an MCP server, with Claude Code, Codex, Cursor and Antigravity configuration.

### Fixed

- `smithers-fusions skills add` installed nine generated per-command skills and never the hand-written skill that teaches the loop and its rules. It now installs that skill beside them.
- `smithers-fusions --mcp` listed four search-and-call tools (`search_tools`, `get_tool_details`, `call_read_tool`, `call_write_tool`) instead of the nine commands on any fresh install, because `incur` 0.4.15 changed its default and only this repository's lockfile still held 0.4.8. The server now lists `plan`, `implement`, `review`, `fix`, `resume`, `reject`, `status`, `result` and `fuse` directly, and `incur` is required at 0.4.15 or later.

- `fuse()` / `fuseWith()` returned the empty judgment for every fusion. smithers stores `uniqueInsights` and `blindSpots` in snake_case columns; the raw row reader returned the column names, so the judge's row never matched the judgment schema and the fallback was used silently. Rows are now read through smithers' `loadOutputs`.
- Answer text that was itself JSON was rewritten on the way back (`{ "a": 1 }` became `{"a":1}`, `"quoted"` lost its quotes). Answers are now returned verbatim.
- A panelist that omitted the optional `confidence` was dropped from `FuseResult.panel` and from the judge prompt, because SQL NULL read back as `null`. The coercer now drops null-valued keys the field schema does not accept.
- Panel ids could collide (`["a", "a", "a#2"]` produced two members named `a#2`). A repeated id now takes the first free `#n` suffix.
- A model spec naming an inherited `Object.prototype` member (`constructor`, `toString`, `__proto__`) was treated as a provider, and as an object spec could return a non-agent. Dispatch tables now use own-key lookup.
- `--session ../../x` created and read a run database outside the run directory. Run ids with a path separator or NUL are rejected; the CLI reports them as `SESSION_NOT_FOUND`.
- `safeCoerce` threw a `TypeError` on a cyclic object or BigInt in a string field instead of returning `undefined`.
- `--judge ""` was accepted as a model named `""`; a blank judge now falls back to the default judge.
- Five CLI tests depended on the developer's real `~/.smithers` account registry and failed on a clean machine. The test suite now runs against an empty throwaway registry.

### Added

- Lean 4.35.0 proof suite (`verify/lean`) for the phase deriver, model routing, panel/judge defaults and call budgets, with an axiom audit and a `fusions-lean-ref` oracle executable.
- Lean↔TypeScript differential fuzzer (`verify/diff/lean_ts_diff.ts`).
- Fail-closed SMT-LIB2 suite (`verify/smt`) with source pins (`model_pins.json`).
- `SAFETY.md` and the zero-drift linter `scripts/check-safety-audit.py`.
- Property fuzz targets (`test/fuzz`) for the engine, JSON coercion, routing, the SQL boundary, CLI argv and the fusion runtime.
- Benchmarks with a zero-tolerance parity gate (`bench`).
- `verify.yml`, `fuzz.yml` and `uphill.yml` workflows, Uphill metrics, and `scripts/verify-all.sh`.

## 0.1.0 - 2026-06-16

### Added

- Initial release of smithers-fusions: a local model-fusion engine that fans prompts across a panel, judges consensus and blind spots, then synthesizes a final answer.
- Durable plan -> implement -> review -> fix coding loop where every phase is a fusion.
- CLI (`smithers-fusions`) and programmatic APIs (`fuse`, `fuseWith`, `SmithersFusionsEngine`) powered by smithers + incur, using the user's own subscription agents by default.
