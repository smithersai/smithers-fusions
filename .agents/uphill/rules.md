# Rules

Uphill writes these rules from each metric's `description`. Write code that meets them. `uphill` scores each metric against its target, and `uphill --compare HEAD --compact` lists what a change made worse.

## Safety & Boundaries

Safety audit coverage and the hard rules from AGENTS.md for production TypeScript in src/.

- Keep SAFETY.md in exact agreement with src/ (python3 scripts/check-safety-audit.py reports 0 drift, 0 unaudited, 0 stale).
- Never use @ts-ignore, @ts-expect-error, @ts-nocheck or eslint-disable in production src/**/*.ts.
- Import only the public smithers-orchestrator barrel and @smithers-orchestrator/accounts in src/**/*.ts; never an internal subpackage.
- Remove `as any`, `: any` and `<any>` from production src/**/*.ts; narrow with unknown and a type guard instead. At most 0.

## Verification & Tests

Formal proofs (Lean 4 and SMT-LIB2), source pins, fuzz targets and unit-test coverage.

- Never commit `sorry` or an `axiom` declaration in verify/lean/**/*.lean; close every proof.
- Add Lean 4 theorems in verify/lean/ for the phase deriver, routing, panel defaults and budgets. At least 80.
- Add source-pinned SMT-LIB2 proofs in verify/smt/proofs/ for decision logic and guards. At least 30.
- Pin every modeled function and constant in verify/smt/model_pins.json so source drift fails CI. At least 30.
- Add a fuzz target in test/fuzz/ for every boundary that takes untrusted input. At least 8.
- Give every production module src/<name>.ts a unit test file test/unit/<name>.test.ts. At least 100.

## Footprint & Modularity

Keep modules small enough to audit (AGENTS.md: keep modules small and individually unit-tested).

- Keep each production file in src/ under 400 lines; split a module that grows past it. At most 400.

## Documentation

Link integrity of the root Markdown files.

- Fix broken relative links in README.md, AGENTS.md, SAFETY.md, SKILL.md and CHANGELOG.md.
