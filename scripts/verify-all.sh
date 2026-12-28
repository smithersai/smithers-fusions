#!/usr/bin/env bash
# Run every quality gate of smithers-fusions and print one PASS/FAIL line per gate.
#
#   bash scripts/verify-all.sh              # all gates
#   bash scripts/verify-all.sh --mutations  # also prove the gates fail closed
#
# Needs on PATH: bun, python3, z3, lean + lake (elan; version pinned by
# verify/lean/lean-toolchain). Tunables: DIFF_ITERS, FUZZ_SCALE, BENCH_ROUNDS.
set -uo pipefail
cd "$(dirname "$0")/.."

MUTATIONS=0
[[ "${1:-}" == "--mutations" ]] && MUTATIONS=1
RESULTS=()
FAILED=0

gate() {
  local name="$1"
  shift
  echo
  echo "=== ${name}"
  if "$@"; then
    RESULTS+=("PASS ${name}")
  else
    RESULTS+=("FAIL ${name}")
    FAILED=1
  fi
}

# A mutation gate passes when the wrapped check FAILS on the mutated tree.
must_fail() {
  if "$@" >/tmp/must-fail.log 2>&1; then
    echo "the check accepted the mutation:"
    tail -5 /tmp/must-fail.log
    return 1
  fi
  tail -3 /tmp/must-fail.log
  return 0
}

lean_clean() {
  if grep -rnE '\b(sorry|admit)\b|^\s*axiom\s' verify/lean --include='*.lean' --exclude-dir=.lake; then
    echo "sorry/admit/axiom found"
    return 1
  fi
  (cd verify/lean && lake build 2>&1 | tee /tmp/lake-build.log | grep -v '^trace')
  if grep -nE '^(warning|error):' /tmp/lake-build.log; then
    echo "lake build reported a warning or error"
    return 1
  fi
  grep -q 'Build completed successfully' /tmp/lake-build.log
}

z3_expect_unsat() { [[ "$(z3 -T:60 "$1" | head -1)" == "unsat" ]]; }

quiet() { "$@" 2>&1 | grep -vE '^timestamp=|^\[smithers\]|^\(pass\)'; return "${PIPESTATUS[0]}"; }

gate "install" bun install --frozen-lockfile
gate "typecheck" bun run typecheck
gate "unit + integration tests" quiet bun test
gate "build" quiet bun run build
gate "lean: 0 sorry, lake build, 0 warnings" lean_clean
gate "lean<->ts differential fuzz" bun verify/diff/lean_ts_diff.ts --iters "${DIFF_ITERS:-200000}"
gate "smt: proofs + source pins (--check)" python3 verify/smt/run_smt_suite.py --check
gate "safety audit linter self-test" python3 scripts/check-safety-audit.py --self-test
gate "safety audit: zero drift" python3 scripts/check-safety-audit.py --stats
gate "fuzz campaign" quiet bun test/fuzz/run.ts --scale "${FUZZ_SCALE:-1}"
gate "benchmarks + parity gate" quiet bun bench/run.ts --rounds "${BENCH_ROUNDS:-30}"

if [[ "${MUTATIONS}" == "1" ]]; then
  BACKUP="$(mktemp -d)"
  cp -R src verify/smt SAFETY.md "${BACKUP}/"
  restore() { rm -rf src verify/smt; cp -R "${BACKUP}/src" src; cp -R "${BACKUP}/smt" verify/smt; cp "${BACKUP}/SAFETY.md" SAFETY.md; }

  # 1. A pin that no longer matches its source span.
  python3 - <<'PY'
import json
path = "verify/smt/model_pins.json"
pins = json.load(open(path))
pins[sorted(pins)[0]] = "0" * 16
json.dump(pins, open(path, "w"), indent=2, sort_keys=True)
PY
  gate "fail-closed: mutated pin is rejected" must_fail python3 verify/smt/run_smt_suite.py --check --no-solve
  restore

  # 2. A modeled source constant changes (16 -> 15 review iterations).
  sed -i.bak 's/export const MAX_REVIEW_ITERATIONS = 16;/export const MAX_REVIEW_ITERATIONS = 15;/' src/pipeline.ts
  gate "fail-closed: source drift is rejected" must_fail python3 verify/smt/run_smt_suite.py --check --no-solve
  restore

  # 3. A committed proof is hand-edited.
  echo "; edited" >> verify/smt/proofs/engine_deny_stops_run.smt2
  gate "fail-closed: hand-edited proof is rejected" must_fail python3 verify/smt/run_smt_suite.py --check --no-solve
  restore

  # 4. A proof's claim is weakened into something false: the solver must answer sat, and the suite must fail.
  sed -i.bak 's/(assert (not (and (= e_phase_n p_stopped)/(assert (not (and (= e_phase_n p_done)/' verify/smt/proofs/engine_deny_stops_run.smt2
  gate "fail-closed: a false claim is refuted by the solver" must_fail z3_expect_unsat verify/smt/proofs/engine_deny_stops_run.smt2
  restore

  # 5. Production logic changes under the Lean model: a denied review gate no longer stops the run.
  sed -i.bak 's/if (!approved(`review-${k}-gate`)) return mk("stopped", null, k, lgtm, rOut);/if (!approved(`review-${k}-gate`)) return mk("review", null, k, lgtm, rOut);/' src/engine.ts
  gate "fail-closed: differential fuzz catches a deriver bug" must_fail bun verify/diff/lean_ts_diff.ts --iters 5000
  gate "fail-closed: engine fuzz catches a deriver bug" must_fail bun test/fuzz/run.ts --scale 0.01 --only engine-driver-walk
  restore

  # 6. Production routing changes under the Lean model: `compat` stops being an alias.
  sed -i.bak 's/  compat: "openai-compatible",/  compat: "openai",/' src/agents.ts
  gate "fail-closed: differential fuzz catches a routing bug" must_fail bun verify/diff/lean_ts_diff.ts --iters 5000
  restore

  # 7. A new unaudited safety operation appears in src/.
  printf '\nexport function leak(): void {\n  rmSync("/tmp/x");\n}\n' >> src/outputs.ts
  gate "fail-closed: unaudited operation is rejected" must_fail python3 scripts/check-safety-audit.py
  restore

  # 8. A benchmarked function returns a wrong answer.
  sed -i.bak 's/    for (let n = 2; used.has(id); n++) id = `${baseId}#${n}`;/    for (let n = 3; used.has(id); n++) id = `${baseId}#${n}`;/' src/agents.ts
  gate "fail-closed: benchmark parity gate rejects a wrong answer" must_fail bun bench/run.ts --rounds 1
  restore
  # 9. The persisted sequence number accidentally survives public output projection.
  sed -i.bak 's/__smithersProvenanceSeq: _seq, //' src/engine.ts
  gate "fail-closed: engine fuzz rejects durable output metadata" must_fail bun test/fuzz/run.ts --scale 0.01 --only engine-driver-walk
  restore
  rm -rf "${BACKUP}"
  find src verify/smt -name '*.bak' -delete
fi

echo
echo "=== summary"
printf '%s\n' "${RESULTS[@]}"
exit "${FAILED}"
