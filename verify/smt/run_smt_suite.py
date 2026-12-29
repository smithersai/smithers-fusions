#!/usr/bin/env python3
"""
smithers-fusions standalone SMT-LIB2 verification suite.

Generates one self-contained, human-readable `.smt2` file per theorem into
`verify/smt/proofs/` and solves each with Z3.

Every theorem file asserts its hypotheses and the NEGATION of its claim, so the
expected answer is `unsat`: no assignment of the modeled inputs violates the
claim. Every theorem with hypotheses also gets a vacuity file in
`proofs/vacuity/` that asserts only the hypotheses; its expected answer is
`sat`, which proves the hypotheses do not contradict each other (contradictory
hypotheses would make any claim vacuously `unsat`).

Replay any proof by hand:
    z3 verify/smt/proofs/engine_deny_stops_run.smt2

The models are not hand-typed constants. Table contents, limits and the review
budget are read out of the TypeScript sources at generation time
(`PROVIDER_KEYWORDS`, `MAX_REVIEW_ITERATIONS`, the `order` array of
`defaultJudge`, the regex of `assertSafeTableName`, ...).

Model drift guard: the source text of every modeled function and constant is
hashed and compared with `verify/smt/model_pins.json`. A changed span fails the
suite until an agent or maintainer checks the model against the change
and runs `--update-pins`. A
missing pin file, a missing pin, or a stale extra pin also fails.

Fail closed: a missing solver, a timeout, an `unknown`, a parse error, a
generated file that differs from the committed one (`--check`), or a file in
`proofs/` the suite did not generate all exit non-zero.

Usage:
    python3 verify/smt/run_smt_suite.py              # regenerate proofs, check pins, solve
    python3 verify/smt/run_smt_suite.py --check      # CI: committed proofs must match, check pins, solve
    python3 verify/smt/run_smt_suite.py --update-pins
    python3 verify/smt/run_smt_suite.py --no-solve   # generate + pins only (no z3 needed)

Dependencies: Python 3 standard library, `z3` on PATH.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import dataclasses
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROOFS = HERE / "proofs"
VACUITY = PROOFS / "vacuity"
PINS_FILE = HERE / "model_pins.json"

AGENTS = "src/agents.ts"
ENGINE = "src/engine.ts"
PIPELINE = "src/pipeline.ts"
FUSION = "src/fusion.ts"
OUTPUTS = "src/outputs.ts"
COERCE = "src/coerce.ts"

# ---------------------------------------------------------------------------
# TypeScript source extraction (read-only)
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class SourceRef:
    path: str
    symbol: str
    kind: str  # "function" | "const"

    @property
    def key(self) -> str:
        return f"{self.path}::{self.symbol}"


def fn(path: str, symbol: str) -> SourceRef:
    return SourceRef(path, symbol, "function")


def const(path: str, symbol: str) -> SourceRef:
    return SourceRef(path, symbol, "const")


_source_cache: Dict[str, str] = {}


def read_source(rel: str) -> str:
    if rel not in _source_cache:
        _source_cache[rel] = (REPO / rel).read_text()
    return _source_cache[rel]


def _skip_string(text: str, i: int) -> int:
    """`i` is at an opening quote; return the index just past the closing quote."""
    quote = text[i]
    i += 1
    while i < len(text):
        c = text[i]
        if c == "\\":
            i += 2
            continue
        if quote == "`" and c == "$" and text[i + 1 : i + 2] == "{":
            i = _match(text, i + 1, "{", "}") + 1
            continue
        if c == quote:
            return i + 1
        i += 1
    raise LookupError("unterminated string literal")


def _skip_trivia(text: str, i: int) -> Optional[int]:
    """If a comment or string starts at `i`, return the index just past it."""
    if text.startswith("//", i):
        end = text.find("\n", i)
        return len(text) if end == -1 else end
    if text.startswith("/*", i):
        return text.index("*/", i) + 2
    if text[i] in "'\"`":
        return _skip_string(text, i)
    return None


def _match(text: str, i: int, open_: str, close: str) -> int:
    """`i` is at `open_`; return the index of its matching `close`."""
    depth = 0
    while i < len(text):
        skipped = _skip_trivia(text, i)
        if skipped is not None:
            i = skipped
            continue
        c = text[i]
        if c == open_:
            depth += 1
        elif c == close:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise LookupError(f"unbalanced `{open_}`")


def extract(ref: SourceRef) -> Tuple[int, str]:
    """Return (1-based line, exact source text) of the function or const named by `ref`."""
    text = read_source(ref.path)
    name = re.escape(ref.symbol)
    if ref.kind == "function":
        m = re.search(r"^[ \t]*(?:export )?(?:async )?function " + name + r"\b", text, re.M)
        if not m:
            raise LookupError(f"{ref.path}: function `{ref.symbol}` not found (model is stale)")
        params_close = _match(text, text.index("(", m.end()), "(", ")")
        end = _match(text, text.index("{", params_close), "{", "}")
    else:
        m = re.search(r"^(?:export )?const " + name + r"\b", text, re.M)
        if not m:
            raise LookupError(f"{ref.path}: const `{ref.symbol}` not found (model is stale)")
        i = m.end()
        depth = 0
        while True:
            if i >= len(text):
                raise LookupError(f"{ref.path}: const `{ref.symbol}` has no terminating `;`")
            skipped = _skip_trivia(text, i)
            if skipped is not None:
                i = skipped
                continue
            c = text[i]
            if c in "([{":
                depth += 1
            elif c in ")]}":
                depth -= 1
            elif c == ";" and depth == 0:
                break
            i += 1
        end = i
    start = m.start()
    return text.count("\n", 0, start) + 1, text[start : end + 1]


def span_hash(ref: SourceRef) -> str:
    _, body = extract(ref)
    normalized = "\n".join(line.rstrip() for line in body.strip().splitlines())
    return hashlib.sha256(normalized.encode()).hexdigest()[:16]


def body_of(ref: SourceRef) -> str:
    return extract(ref)[1]


def int_const(ref: SourceRef) -> int:
    m = re.search(r"=\s*([0-9][0-9_]*)\s*;", body_of(ref))
    if not m:
        raise LookupError(f"{ref.key}: expected a numeric literal")
    return int(m.group(1).replace("_", ""))


def object_entries(ref: SourceRef) -> List[Tuple[str, str]]:
    """`key: value` pairs of a flat object literal const."""
    body = body_of(ref)
    inner = body[body.index("{", body.index("=")) + 1 : body.rindex("}")]
    inner = re.sub(r"//[^\n]*", "", inner)
    pairs = re.findall(r'(?:"([^"]+)"|([A-Za-z_][\w]*))\s*:\s*([^,\n]+)', inner)
    if not pairs:
        raise LookupError(f"{ref.key}: no entries found")
    return [(a or b, value.strip().strip('"')) for a, b, value in pairs]


def string_array_in(text: str, anchor: str, where: str) -> List[str]:
    """String elements of the first array literal after `anchor` in `text`."""
    at = text.find(anchor)
    if at == -1:
        raise LookupError(f"{where}: `{anchor}` not found")
    open_ = text.index("[", at + len(anchor) - 1 if anchor.endswith("[") else at + len(anchor))
    close = _match(text, open_, "[", "]")
    items = re.findall(r'"([^"]*)"', text[open_ : close + 1])
    if not items:
        raise LookupError(f"{where}: empty array after `{anchor}`")
    return items


# ---------------------------------------------------------------------------
# Facts read from the sources
# ---------------------------------------------------------------------------

R_MAX_ITERS = const(PIPELINE, "MAX_REVIEW_ITERATIONS")
R_MAX_PANEL = const(AGENTS, "MAX_DEFAULT_PANEL")
R_RETRIES = const(FUSION, "DEFAULT_RETRIES")
R_TIMEOUT = const(FUSION, "DEFAULT_TIMEOUT_MS")
R_KEYWORDS = const(AGENTS, "PROVIDER_KEYWORDS")
R_SUB_CLASSES = const(AGENTS, "SUBSCRIPTION_CLASSES")
R_ACCOUNT_CLASSES = const(AGENTS, "ACCOUNT_CLASSES")
R_TERMINAL = const(ENGINE, "TERMINAL_PHASES")

R_DERIVE = fn(ENGINE, "deriveStateFromOutputs")
R_LIFECYCLE = fn(ENGINE, "lifecycleStatus")
R_TERMINAL_RUN = fn(ENGINE, "isTerminalRunStatus")
R_BUILD_PIPELINE = fn(PIPELINE, "buildPipeline")
R_OWN = fn(AGENTS, "own")
R_PARSE_SPEC = fn(AGENTS, "parseSpecString")
R_DISPATCH = fn(AGENTS, "agentFromNormalized")
R_DEFAULT_PANEL = fn(AGENTS, "defaultPanel")
R_DEFAULT_JUDGE = fn(AGENTS, "defaultJudge")
R_FUSE_WITH = fn(FUSION, "fuseWith")
R_STORAGE = fn(FUSION, "synthesisStorage")
R_FAIL_FAST = fn(FUSION, "schemaFailFastAgent")
R_STRUCTURED = fn(FUSION, "structuredOutputFromResult")
R_CANDIDATE = fn(FUSION, "isStructuredFailFastCandidate")
R_TABLE_GUARD = fn(OUTPUTS, "assertSafeTableName")
R_READ_OUTPUTS = fn(OUTPUTS, "readOutputs")
R_SAFE_COERCE = fn(COERCE, "safeCoerce")
R_COERCE = fn(COERCE, "coerceToSchema")

MAX_ITERS = int_const(R_MAX_ITERS)
MAX_PANEL = int_const(R_MAX_PANEL)
RETRIES = int_const(R_RETRIES)
TIMEOUT_MS = int_const(R_TIMEOUT)
KEYWORDS = object_entries(R_KEYWORDS)  # [(token, provider)]
SUBSCRIPTIONS = [k for k, _ in object_entries(R_SUB_CLASSES)]
ACCOUNT_PROVIDERS = [k for k, _ in object_entries(R_ACCOUNT_CLASSES)]
TERMINAL_PHASES = string_array_in(body_of(R_TERMINAL), "new Set(", R_TERMINAL.key)
JUDGE_ORDER = string_array_in(body_of(R_DEFAULT_JUDGE), "const order: AccountProvider[] =", R_DEFAULT_JUDGE.key)

PHASES = ["plan", "implement", "review", "fix", "done", "stopped", "exhausted"]
STATUSES = [
    "absent",
    "running",
    "finished",
    "failed",
    "cancelled",
    "continued",
    "waiting_approval",
    "waiting_event",
    "waiting_timer",
]

# Names every JavaScript object literal inherits from Object.prototype.
PROTOTYPE_KEYS = [
    "constructor",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "__proto__",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
]


def structural_checks() -> List[str]:
    """Python-level facts the SMT models rely on. Any message here fails the suite."""
    errors: List[str] = []
    if MAX_ITERS < 1:
        errors.append(f"MAX_REVIEW_ITERATIONS = {MAX_ITERS}: the unrolled model needs at least 1")
    for phase in TERMINAL_PHASES:
        if phase not in PHASES:
            errors.append(f"TERMINAL_PHASES names unknown phase `{phase}`")
    if sorted(JUDGE_ORDER) != sorted(ACCOUNT_PROVIDERS):
        errors.append(
            "defaultJudge `order` is not a permutation of the ACCOUNT_CLASSES providers: "
            f"{JUDGE_ORDER} vs {ACCOUNT_PROVIDERS} (an unlisted provider would reach the accounts[0] fallback)"
        )
    if len(set(JUDGE_ORDER)) != len(JUDGE_ORDER):
        errors.append("defaultJudge `order` repeats a provider")
    providers = {p for _, p in KEYWORDS}
    for sub in SUBSCRIPTIONS:
        if sub not in providers:
            errors.append(f"SUBSCRIPTION_CLASSES key `{sub}` is not a PROVIDER_KEYWORDS provider")
    for key in PROTOTYPE_KEYS:
        if key in {k for k, _ in KEYWORDS}:
            errors.append(f"PROVIDER_KEYWORDS declares the Object.prototype name `{key}`")
    guard = body_of(R_TABLE_GUARD)
    if TABLE_REGEX_SOURCE not in guard:
        errors.append(f"assertSafeTableName no longer tests {TABLE_REGEX_SOURCE} (re-derive the SMT regex)")
    if "assertSafeTableName(table)" not in body_of(R_READ_OUTPUTS).split("new Database")[0]:
        errors.append("readOutputs no longer calls assertSafeTableName before opening the database")
    for needle, ref in [
        ("Object.hasOwn(table, key)", R_OWN),
        ("own(PROVIDER_KEYWORDS, head)", R_PARSE_SPEC),
        ("own(PROVIDER_KEYWORDS, spec)", R_PARSE_SPEC),
        ("own(SUBSCRIPTION_CLASSES, provider)", R_DISPATCH),
    ]:
        if needle not in body_of(ref):
            errors.append(f"{ref.key} no longer contains `{needle}` (own-key lookup is a model assumption)")
    return errors


TABLE_REGEX_SOURCE = "/^[A-Za-z_][A-Za-z0-9_]*$/"

# ---------------------------------------------------------------------------
# SMT-LIB2 text helpers
# ---------------------------------------------------------------------------


def conj(terms: Sequence[str]) -> str:
    if not terms:
        return "true"
    if len(terms) == 1:
        return terms[0]
    return "(and\n    " + "\n    ".join(terms) + ")"


def disj(terms: Sequence[str]) -> str:
    if not terms:
        return "false"
    if len(terms) == 1:
        return terms[0]
    return "(or\n    " + "\n    ".join(terms) + ")"


def num(value: int) -> str:
    return str(value) if value >= 0 else f"(- {-value})"


def smt_string(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


# --- The durable run: engine (deriveStateFromOutputs) and pipeline (buildPipeline) ---

NO_GATE = -1
GATE_PLAN = 0
GATE_IMPL = 1


def gate_review(k: int) -> int:
    return 2 + 2 * k


def gate_fix(k: int) -> int:
    return 3 + 2 * k


def gate_label(i: int) -> str:
    if i == GATE_PLAN:
        return "plan-gate"
    if i == GATE_IMPL:
        return "impl-gate"
    k, is_fix = divmod(i - 2, 2)
    return f"fix-{k}-gate" if is_fix else f"review-{k}-gate"


ALL_GATES = [GATE_PLAN, GATE_IMPL] + [g for k in range(MAX_ITERS) for g in (gate_review(k), gate_fix(k))]

RUN_SORTS = f"""(declare-datatypes ((Gate 0)) (((undecided) (approved) (denied))))
(declare-datatypes ((Review 0)) (((r_none) (r_lgtm) (r_issues))))
(declare-datatypes ((Phase 0)) ((({") (".join("p_" + p for p in PHASES)}))))
(declare-datatypes ((Status 0)) ((({") (".join("s_" + s for s in STATUSES)}))))"""


def gate_var(i: int, sfx: str = "") -> str:
    if i == GATE_PLAN:
        return "planGate" + sfx
    if i == GATE_IMPL:
        return "implGate" + sfx
    k, is_fix = divmod(i - 2, 2)
    return (f"fixGate_{k}" if is_fix else f"reviewGate_{k}") + sfx


def row_decls(sfx: str = "") -> str:
    """One constant per persisted row the engine and the pipeline read."""
    lines = [
        f"(declare-const plan{sfx} Bool)        ; plan-synth row exists",
        f"(declare-const planGate{sfx} Gate)    ; plan-gate row: absent / approved === true / otherwise",
        f"(declare-const impl{sfx} Bool)        ; impl-synth row exists",
        f"(declare-const implGate{sfx} Gate)",
    ]
    for k in range(MAX_ITERS):
        lines.append(
            f"(declare-const review_{k}{sfx} Review) (declare-const reviewGate_{k}{sfx} Gate) "
            f"(declare-const fix_{k}{sfx} Bool) (declare-const fixGate_{k}{sfx} Gate)"
        )
    return "\n".join(lines)


Tree = tuple

ENGINE_KEYS = [("phase", "Phase"), ("gate", "Int"), ("iter", "Int"), ("lgtm", "Int")]


def _leaf(phase: str, gate: int, iteration: int, lgtm: str) -> Tree:
    return ("leaf", {"phase": "p_" + phase, "gate": num(gate), "iter": num(iteration), "lgtm": lgtm})


def _ite(cond: str, then: Tree, other: Tree) -> Tree:
    return ("ite", cond, then, other)


def loop_tree(k: int, sfx: str = "") -> Tree:
    """Iteration `k` of the review->fix loop of deriveStateFromOutputs, branch for branch."""
    null, false, true = num(-1), "0", "1"
    if k == MAX_ITERS:
        return _leaf("exhausted", NO_GATE, MAX_ITERS, false)
    review, review_gate = f"review_{k}{sfx}", f"reviewGate_{k}{sfx}"
    fix, fix_gate = f"fix_{k}{sfx}", f"fixGate_{k}{sfx}"
    lgtm = f"(ite (= {review} r_lgtm) 1 0)"
    return _ite(
        f"(= {review} r_none)",
        _leaf("review", NO_GATE, k, null),
        _ite(
            f"(= {review_gate} undecided)",
            _leaf("review", gate_review(k), k, lgtm),
            _ite(
                f"(not (= {review_gate} approved))",
                _leaf("stopped", NO_GATE, k, lgtm),
                _ite(
                    f"(= {review} r_lgtm)",
                    _leaf("done", NO_GATE, k, true),
                    _ite(
                        f"(not {fix})",
                        _leaf("fix", NO_GATE, k, false),
                        _ite(
                            f"(= {fix_gate} undecided)",
                            _leaf("fix", gate_fix(k), k, false),
                            _ite(
                                f"(not (= {fix_gate} approved))",
                                _leaf("stopped", NO_GATE, k, false),
                                ("next", k + 1),
                            ),
                        ),
                    ),
                ),
            ),
        ),
    )


def head_tree(sfx: str = "") -> Tree:
    """The plan and implement prefix of deriveStateFromOutputs."""
    null = num(-1)
    return _ite(
        f"(not plan{sfx})",
        _leaf("plan", NO_GATE, 0, null),
        _ite(
            f"(= planGate{sfx} undecided)",
            _leaf("plan", GATE_PLAN, 0, null),
            _ite(
                f"(not (= planGate{sfx} approved))",
                _leaf("stopped", NO_GATE, 0, null),
                _ite(
                    f"(not impl{sfx})",
                    _leaf("implement", NO_GATE, 0, null),
                    _ite(
                        f"(= implGate{sfx} undecided)",
                        _leaf("implement", GATE_IMPL, 0, null),
                        _ite(f"(not (= implGate{sfx} approved))", _leaf("stopped", NO_GATE, 0, null), ("next", 0)),
                    ),
                ),
            ),
        ),
    )


def render_tree(tree: Tree, key: str, sfx: str) -> str:
    if tree[0] == "leaf":
        return tree[1][key]
    if tree[0] == "next":
        return f"loop{tree[1]}_{key}{sfx}"
    _, cond, then, other = tree
    return f"(ite {cond} {render_tree(then, key, sfx)} {render_tree(other, key, sfx)})"


def engine_defs(sfx: str = "") -> str:
    """deriveStateFromOutputs as closed terms over the row constants."""
    out = [f"; --- src/engine.ts deriveStateFromOutputs, unrolled for MAX_REVIEW_ITERATIONS = {MAX_ITERS} ---"]
    out.append("; gate: -1 = null, 0 = plan-gate, 1 = impl-gate, 2+2k = review-k-gate, 3+2k = fix-k-gate")
    out.append("; lgtm: -1 = null, 0 = false, 1 = true")
    out.append(f"; loopK_*: the result when the review->fix loop enters iteration K (loop{MAX_ITERS}_* = budget spent)")
    for k in range(MAX_ITERS, -1, -1):
        tree = loop_tree(k, sfx)
        for key, sort in ENGINE_KEYS:
            out.append(f"(define-fun loop{k}_{key}{sfx} () {sort} {render_tree(tree, key, sfx)})")
    tree = head_tree(sfx)
    for key, sort in ENGINE_KEYS:
        out.append(f"(define-fun e_{key}{sfx} () {sort} {render_tree(tree, key, sfx)})")
    return "\n".join(out)


def terminal_phase_fun() -> str:
    tests = " ".join(f"(= p p_{phase})" for phase in TERMINAL_PHASES)
    return f"; src/engine.ts TERMINAL_PHASES\n(define-fun terminalPhase ((p Phase)) Bool (or {tests}))"


def pipeline_defs() -> str:
    """buildPipeline's render conditions: which gates and fusion sub-trees the workflow contains."""
    out = ["; --- src/pipeline.ts buildPipeline render conditions ---"]
    out.append("; reached_k: the review->fix loop body runs for iteration k")
    out.append("(define-fun reached_0 () Bool (and plan (= planGate approved) impl (= implGate approved)))")
    for k in range(MAX_ITERS):
        out.append(
            f"(define-fun reached_{k + 1} () Bool (and reached_{k} (= review_{k} r_issues) "
            f"(= reviewGate_{k} approved) fix_{k} (= fixGate_{k} approved)))"
        )
    out.append("; g_i: gate i is rendered")
    out.append(f"(define-fun g_{GATE_PLAN} () Bool plan)")
    out.append(f"(define-fun g_{GATE_IMPL} () Bool (and plan (= planGate approved) impl))")
    for k in range(MAX_ITERS):
        out.append(f"(define-fun g_{gate_review(k)} () Bool (and reached_{k} (not (= review_{k} r_none))))")
        out.append(
            f"(define-fun g_{gate_fix(k)} () Bool (and reached_{k} (= review_{k} r_issues) "
            f"(= reviewGate_{k} approved) fix_{k}))"
        )
    out.append("; fusionPending_*: a rendered fusion sub-tree whose synthesizer row is missing")
    out.append("(define-fun fusionPending_plan () Bool (not plan))")
    out.append("(define-fun fusionPending_impl () Bool (and plan (= planGate approved) (not impl)))")
    for k in range(MAX_ITERS):
        out.append(f"(define-fun fusionPending_review_{k} () Bool (and reached_{k} (= review_{k} r_none)))")
        out.append(
            f"(define-fun fusionPending_fix_{k} () Bool (and reached_{k} (= review_{k} r_issues) "
            f"(= reviewGate_{k} approved) (not fix_{k})))"
        )
    gates_open = " ".join(f"(and g_{i} (= {gate_var(i)} undecided))" for i in ALL_GATES)
    fusions = ["fusionPending_plan", "fusionPending_impl"]
    for k in range(MAX_ITERS):
        fusions += [f"fusionPending_review_{k}", f"fusionPending_fix_{k}"]
    out.append("; workLeft: the workflow still holds a runnable task or an undecided gate")
    out.append(f"(define-fun gateOpen () Bool (or {gates_open}))")
    out.append(f"(define-fun workLeft () Bool (or gateOpen {' '.join(fusions)}))")
    return "\n".join(out)


def status_defs() -> str:
    """The `mk` closure of deriveStateFromOutputs: needsResume and the lifecycle status."""
    return f"""{terminal_phase_fun()}
; real: the run status smithers reports (`realStatus`); s_absent = undefined
(declare-const real Status)
; src/engine.ts isTerminalRunStatus
(define-fun terminalRun () Bool (or (= real s_finished) (= real s_failed) (= real s_cancelled)))
(define-fun needs () Bool (and (= e_gate (- 1)) (not (terminalPhase e_phase))))
(define-fun terminalBeforeGate () Bool (and needs terminalRun))
; src/engine.ts lifecycleStatus
(define-fun lifecycle () Status
  (ite (= real s_failed) s_failed
  (ite (= real s_cancelled) s_cancelled
  (ite (or (= e_phase p_done) (= e_phase p_exhausted)) s_finished
  (ite (= e_phase p_stopped) (ite (= real s_absent) s_finished real)
  (ite (not (= e_gate (- 1))) s_waiting_approval
  (ite (= real s_finished) s_finished s_running)))))))
(define-fun status () Status (ite terminalBeforeGate s_failed lifecycle))
(define-fun needsResume () Bool (and needs (not terminalBeforeGate)))"""


RUN_BASE = "\n".join([RUN_SORTS, row_decls(), engine_defs()])
RUN_WITH_PIPELINE = "\n".join([RUN_BASE, pipeline_defs()])
RUN_WITH_STATUS = "\n".join([RUN_BASE, status_defs()])

ENGINE_SOURCES = [R_DERIVE, R_MAX_ITERS]
PIPELINE_SOURCES = [R_DERIVE, R_BUILD_PIPELINE, R_MAX_ITERS]
STATUS_SOURCES = [R_DERIVE, R_LIFECYCLE, R_TERMINAL_RUN, R_TERMINAL, R_MAX_ITERS]

ABSTRACTION_NOTE = (
    "Rows are abstracted to what the code reads: a synthesizer row exists or not; a review row\n"
    "is r_lgtm when `lgtm === true`, else r_issues; a gate row is absent (undecided), or has\n"
    "`approved === true` (approved), or anything else (denied). The claim is checked over ALL\n"
    f"3^{2 * MAX_ITERS + 2} * 2^{MAX_ITERS + 2} * 3^{MAX_ITERS} row combinations, including ones no real run can produce."
)


def decided_copy(decision: str) -> str:
    """Rows after `approveNode`/`denyNode` recorded `decision` on the pending gate; everything else unchanged."""
    lines = [row_decls("_n"), engine_defs("_n")]
    frame = ["(= plan_n plan)", "(= impl_n impl)"]
    for k in range(MAX_ITERS):
        frame += [f"(= review_{k}_n review_{k})", f"(= fix_{k}_n fix_{k})"]
    for i in ALL_GATES:
        frame.append(f"(= {gate_var(i, '_n')} (ite (= e_gate {i}) {decision} {gate_var(i)}))")
    return "\n".join(lines), conj(frame)


# ---------------------------------------------------------------------------
# Theorem model
# ---------------------------------------------------------------------------


@dataclasses.dataclass
class Theorem:
    name: str
    claim: str
    decls: str
    hyps: List[Tuple[str, str]]  # (label, term)
    goal: str
    sources: List[SourceRef]
    notes: str = ""
    logic: str = "ALL"

    def render(self, vacuity: bool) -> str:
        status = "sat" if vacuity else "unsat"
        out: List[str] = []
        out.append(";; " + "=" * 74)
        out.append(f";; Theorem : {self.name}" + ("  [VACUITY CHECK]" if vacuity else ""))
        out.append(";; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)")
        out.append(";; Claim   :")
        for line in self.claim.strip().splitlines():
            out.append(";;   " + line)
        if self.notes:
            out.append(";; Notes   :")
            for line in self.notes.strip().splitlines():
                out.append(";;   " + line)
        out.append(";; Models  :")
        for ref in self.sources:
            out.append(f";;   {ref.key}  (pinned in verify/smt/model_pins.json)")
        if vacuity:
            out.append(";; Method  : assert the hypotheses only. `sat` shows they are jointly satisfiable,")
            out.append(";;           so the main proof is not vacuous.")
        else:
            out.append(";; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no")
            out.append(";;           counterexample exists.")
        out.append(f";; Expect  : {status}")
        out.append(";; " + "=" * 74)
        out.append(f"(set-info :status {status})")
        out.append(f"(set-logic {self.logic})")
        out.append("")
        out.append(self.decls.strip())
        out.append("")
        for label, term in self.hyps:
            out.append(f"; hypothesis: {label}")
            out.append(f"(assert {term})")
        if not vacuity:
            out.append("; negated claim")
            out.append(f"(assert (not {self.goal}))")
        out.append("")
        out.append("(check-sat)")
        out.append("")
        return "\n".join(out)


def run_theorems() -> List[Theorem]:
    ts: List[Theorem] = []

    # 1. The engine never invents a gate.
    ts.append(
        Theorem(
            name="engine_pending_gate_is_rendered_undecided",
            claim=(
                "Whenever deriveStateFromOutputs reports a pending gate, buildPipeline renders that\n"
                "exact Approval node and its decision row is absent. `advance` therefore never calls\n"
                "approveNode/denyNode on a node the workflow does not contain or already decided."
            ),
            decls=RUN_WITH_PIPELINE,
            hyps=[],
            goal=conj([f"(=> (= e_gate {i}) (and g_{i} (= {gate_var(i)} undecided)))" for i in ALL_GATES]),
            sources=PIPELINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 2. The engine never misses a gate.
    ts.append(
        Theorem(
            name="pipeline_undecided_gate_is_engine_pending",
            claim=(
                "Whenever the workflow contains an undecided Approval node, deriveStateFromOutputs\n"
                "reports exactly that node as the pending gate. At most one gate is ever open, and\n"
                "the engine cannot overlook it and report the run as resumable or finished."
            ),
            decls=RUN_WITH_PIPELINE,
            hyps=[],
            goal=conj([f"(=> (and g_{i} (= {gate_var(i)} undecided)) (= e_gate {i}))" for i in ALL_GATES]),
            sources=PIPELINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 3. needsResume means resume() has a task to run.
    resumable = [
        "(=> (and (= e_gate (- 1)) (= e_phase p_plan)) fusionPending_plan)",
        "(=> (and (= e_gate (- 1)) (= e_phase p_implement)) fusionPending_impl)",
    ]
    for k in range(MAX_ITERS):
        resumable.append(f"(=> (and (= e_gate (- 1)) (= e_phase p_review) (= e_iter {k})) fusionPending_review_{k})")
        resumable.append(f"(=> (and (= e_gate (- 1)) (= e_phase p_fix) (= e_iter {k})) fusionPending_fix_{k})")
    ts.append(
        Theorem(
            name="engine_resumable_phase_has_missing_synth",
            claim=(
                "When the engine reports a non-terminal phase with no pending gate (the needsResume\n"
                "shape), the workflow renders that phase's fusion at that iteration and its\n"
                "synthesizer row is missing. resume() therefore always has a task to run: the engine\n"
                "never asks to resume a run that has nothing left to do."
            ),
            decls=RUN_WITH_PIPELINE,
            hyps=[],
            goal=conj(resumable),
            sources=PIPELINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 4. Terminal iff the workflow is quiescent.
    ts.append(
        Theorem(
            name="engine_terminal_iff_pipeline_quiescent",
            claim=(
                "The engine reports a terminal phase (done / stopped / exhausted) exactly when the\n"
                "workflow holds no undecided gate and no fusion with a missing synthesizer row.\n"
                "No run is declared finished while work remains, and no run with nothing left is\n"
                "reported as still in progress."
            ),
            decls="\n".join([RUN_WITH_PIPELINE, terminal_phase_fun()]),
            hyps=[],
            goal="(= (terminalPhase e_phase) (not workLeft))",
            sources=PIPELINE_SOURCES + [R_TERMINAL],
            notes=ABSTRACTION_NOTE,
        )
    )

    # 5. done iff an approved LGTM review.
    done_witness = disj(
        [f"(and reached_{k} (= review_{k} r_lgtm) (= reviewGate_{k} approved))" for k in range(MAX_ITERS)]
    )
    ts.append(
        Theorem(
            name="engine_done_iff_approved_lgtm",
            claim=(
                "phase = done exactly when some iteration the loop reached holds a review with\n"
                "`lgtm === true` whose gate was approved; and done always carries lgtm = true.\n"
                "A run is never reported done on a non-LGTM verdict, a denied gate, or a spent budget."
            ),
            decls=RUN_WITH_PIPELINE,
            hyps=[],
            goal=f"(and (= (= e_phase p_done) {done_witness})\n    (=> (= e_phase p_done) (= e_lgtm 1)))",
            sources=PIPELINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 6. exhausted iff every iteration was spent.
    ts.append(
        Theorem(
            name="engine_exhausted_iff_budget_spent",
            claim=(
                f"phase = exhausted exactly when all {MAX_ITERS} review->fix iterations ran to an approved fix\n"
                f"without an LGTM; it then reports lgtm = false and iteration = {MAX_ITERS}. Running out of\n"
                "budget is never reported as success."
            ),
            decls=RUN_WITH_PIPELINE,
            hyps=[],
            goal=(
                f"(and (= (= e_phase p_exhausted) reached_{MAX_ITERS})\n"
                f"    (=> (= e_phase p_exhausted) (and (= e_lgtm 0) (= e_iter {MAX_ITERS}) (= e_gate (- 1)))))"
            ),
            sources=PIPELINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 7. Approve moves past the gate.
    decls_n, frame = decided_copy("approved")
    ts.append(
        Theorem(
            name="engine_approve_moves_past_gate",
            claim=(
                "If a gate is pending and approveNode records `approved` on it (every other row\n"
                "unchanged), the re-derived state no longer reports that gate. `advance` cannot spin\n"
                "on one gate."
            ),
            decls="\n".join([RUN_BASE, decls_n]),
            hyps=[
                ("a gate is pending", "(not (= e_gate (- 1)))"),
                ("the pending gate is approved; all other rows are unchanged", frame),
            ],
            goal="(not (= e_gate_n e_gate))",
            sources=ENGINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 8. Deny stops the run.
    decls_n, frame = decided_copy("denied")
    ts.append(
        Theorem(
            name="engine_deny_stops_run",
            claim=(
                "If a gate is pending and denyNode records a denial on it (every other row\n"
                "unchanged), the re-derived state is phase = stopped with no pending gate, at the\n"
                "same iteration. A denial can never be skipped over."
            ),
            decls="\n".join([RUN_BASE, decls_n]),
            hyps=[
                ("a gate is pending", "(not (= e_gate (- 1)))"),
                ("the pending gate is denied; all other rows are unchanged", frame),
            ],
            goal="(and (= e_phase_n p_stopped) (= e_gate_n (- 1)) (= e_iter_n e_iter))",
            sources=ENGINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 9. Counter and verdict consistency.
    ts.append(
        Theorem(
            name="engine_iteration_and_lgtm_consistent",
            claim=(
                f"For every row combination, 0 <= iteration <= {MAX_ITERS} and -1 <= gate <= {max(ALL_GATES)}.\n"
                f"Iteration equals {MAX_ITERS} if and only if the phase is exhausted. The fix phase carries\n"
                "lgtm = false. Plan and implement carry lgtm = null and iteration 0.\n"
                "In all phases lgtm is one of null / false / true."
            ),
            decls=RUN_BASE,
            hyps=[],
            goal=conj(
                [
                    f"(<= 0 e_iter {MAX_ITERS})",
                    f"(= (= e_iter {MAX_ITERS}) (= e_phase p_exhausted))",
                    "(=> (= e_phase p_fix) (= e_lgtm 0))",
                    "(=> (or (= e_phase p_plan) (= e_phase p_implement)) (and (= e_lgtm (- 1)) (= e_iter 0)))",
                    "(or (= e_lgtm (- 1)) (= e_lgtm 0) (= e_lgtm 1))",
                    f"(<= (- 1) e_gate {max(ALL_GATES)})",
                ]
            ),
            sources=ENGINE_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )

    # 10-13. Lifecycle status.
    ts.append(
        Theorem(
            name="status_failed_never_masked",
            claim=(
                "If smithers reports the run failed, the derived status is `failed` for every row\n"
                "combination and phase. A cancelled run is reported `cancelled` or `failed`. The\n"
                "derived status is never the absent placeholder."
            ),
            decls=RUN_WITH_STATUS,
            hyps=[],
            goal=conj(
                [
                    "(=> (= real s_failed) (= status s_failed))",
                    "(=> (= real s_cancelled) (or (= status s_cancelled) (= status s_failed)))",
                    "(not (= status s_absent))",
                ]
            ),
            sources=STATUS_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )
    ts.append(
        Theorem(
            name="status_finished_only_when_terminal",
            claim=(
                "status = finished implies a terminal phase. A run smithers ended before the next\n"
                "gate (plan/implement/review/fix with no synthesizer row and a terminal run status)\n"
                "is reported `failed`, never `finished`."
            ),
            decls=RUN_WITH_STATUS,
            hyps=[],
            goal=conj(
                [
                    "(=> (= status s_finished) (terminalPhase e_phase))",
                    "(=> terminalBeforeGate (and (= status s_failed) (not needsResume)))",
                ]
            ),
            sources=STATUS_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )
    ts.append(
        Theorem(
            name="status_waiting_and_resume_exclusive",
            claim=(
                "A pending gate and needsResume never hold together. With a gate pending the status\n"
                "is waiting-approval unless the runtime reported failed/cancelled. needsResume\n"
                "implies status = running and a live (non-terminal) run status."
            ),
            decls=RUN_WITH_STATUS,
            hyps=[],
            goal=conj(
                [
                    "(not (and (not (= e_gate (- 1))) needsResume))",
                    "(=> (not (= e_gate (- 1))) (or (= status s_waiting_approval) (= status s_failed) (= status s_cancelled)))",
                    "(=> needsResume (and (= status s_running) (not terminalRun)))",
                    "(=> (= status s_waiting_approval) (or (not (= e_gate (- 1))) (= e_phase p_stopped)))",
                ]
            ),
            sources=STATUS_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )
    ts.append(
        Theorem(
            name="status_every_state_classified",
            claim=(
                "Every derived state is exactly one of: waiting at a gate, resumable, terminal, or\n"
                "failed before a gate. There is no state the CLI cannot act on or report."
            ),
            decls=RUN_WITH_STATUS,
            hyps=[],
            goal=(
                "(let ((a (not (= e_gate (- 1)))) (b needsResume) (c (terminalPhase e_phase)) (d terminalBeforeGate))\n"
                "    (and (or a b c d)\n"
                "         (not (and a b)) (not (and a c)) (not (and a d))\n"
                "         (not (and b c)) (not (and b d)) (not (and c d))))"
            ),
            sources=STATUS_SOURCES,
            notes=ABSTRACTION_NOTE,
        )
    )
    return ts


# --- Routing -----------------------------------------------------------------

PROVIDER_INDEX = {p: i for i, p in enumerate(dict.fromkeys(p for _, p in KEYWORDS))}
KEYED = [p for p in PROVIDER_INDEX if p not in SUBSCRIPTIONS]


def routing_defs() -> str:
    lookup = "(- 1)"
    for token, provider in reversed(KEYWORDS):
        lookup = f"(ite (= s {smt_string(token)}) {PROVIDER_INDEX[provider]} {lookup})"
    subs = " ".join(f"(= p {PROVIDER_INDEX[s]})" for s in SUBSCRIPTIONS)
    legend = ", ".join(f"{i} = {p}" for p, i in PROVIDER_INDEX.items())
    return f"""; --- src/agents.ts parseSpecString ---
(declare-const spec String)
(define-fun hasColon () Bool (str.contains spec ":"))
(define-fun colon () Int (str.indexof spec ":" 0))                 ; spec.indexOf(":")
(define-fun head () String (ite hasColon (str.substr spec 0 colon) spec))
(define-fun modelId () String                                        ; spec.slice(colon + 1)
  (ite hasColon (str.substr spec (+ colon 1) (- (str.len spec) (+ colon 1))) ""))
; own(PROVIDER_KEYWORDS, s): own keys only. -1 = undefined. {legend}
(define-fun keyword ((s String)) Int
  {lookup})
(define-fun provider () Int (keyword head))
; A bare unknown token or an unknown head is an account label.
(define-fun accountLabel () String (ite (= provider (- 1)) head ""))
; --- src/agents.ts agentFromNormalized ---
(declare-const accountExists Bool)    ; getAccount(label) is defined
(declare-const providerAccount Bool)  ; a registered account of the subscription provider exists
(declare-const baseUrl Bool)          ; first defined compat endpoint is non-blank
(define-fun isSubscription ((p Int)) Bool (or {subs}))  ; own(SUBSCRIPTION_CLASSES, p)
; Routes: 0 account, 1 unknown-model error, 2 subscription via registered account,
;         3 subscription via default CLI login, 4 anthropic SDK, 5 openai SDK, 6 openrouter,
;         7 openai-compatible, 8 needs-a-model error, 9 needs-a-base-URL error
(define-fun route () Int
  (ite (not (= accountLabel "")) (ite accountExists 0 1)
  (ite (= provider (- 1)) 1
  (ite (isSubscription provider) (ite providerAccount 2 3)
  (ite (= modelId "") 8
  (ite (= provider {PROVIDER_INDEX["anthropic"]}) 4
  (ite (= provider {PROVIDER_INDEX["openai"]}) 5
  (ite (= provider {PROVIDER_INDEX["openrouter"]}) 6
  (ite baseUrl 7 9)))))))))
(define-fun keyed () Bool (and (<= 4 route) (<= route 7)))"""


ROUTING_SOURCES = [R_PARSE_SPEC, R_DISPATCH, R_OWN, R_KEYWORDS, R_SUB_CLASSES]


def routing_theorems() -> List[Theorem]:
    ts: List[Theorem] = []
    ts.append(
        Theorem(
            name="routing_blank_endpoint_rejected",
            claim=(
                "For an OpenRouter or compatible object with a model, a blank explicit URL "
                "is rejected even if the provider default or environment would supply a URL."
            ),
            decls="""; Boolean URL values mean non-blank after trimming.
(declare-const openRouter Bool)
(declare-const hasOverride Bool)
(declare-const overrideValid Bool)
(declare-const envValid Bool)
(define-fun fallback () Bool (or openRouter envValid))
(define-fun selected () Bool (ite hasOverride overrideValid fallback))
(define-fun route () Int (ite selected (ite openRouter 6 7) 9))""",
            hyps=[("a blank explicit URL", "(and hasOverride (not overrideValid))")],
            goal="(= route 9)",
            sources=[R_DISPATCH],
            logic="QF_LIA",
        )
    )
    keyed_tokens = [token for token, provider in KEYWORDS if provider in KEYED]
    ts.append(
        Theorem(
            name="routing_keyed_backend_requires_prefix_and_model",
            claim=(
                "No key by default. For every string spec and every registry/environment state, a\n"
                "key-billed backend (anthropic, openai, openrouter, openai-compatible) is selected\n"
                f"only when the spec spells one of {', '.join(keyed_tokens)} before its\n"
                "first colon AND a non-empty model after it. A bare provider token is rejected with\n"
                "the needs-a-model error instead of running with the token as the model id."
            ),
            decls=routing_defs(),
            hyps=[("a key-billed backend was selected", "keyed")],
            goal=conj(
                [
                    "hasColon",
                    disj([f"(= head {smt_string(t)})" for t in keyed_tokens]),
                    '(not (= modelId ""))',
                ]
            ),
            sources=ROUTING_SOURCES,
            logic="QF_SLIA",
        )
    )
    ts.append(
        Theorem(
            name="routing_prototype_keys_are_not_providers",
            claim=(
                "A spec whose head is a name every object inherits from Object.prototype\n"
                "(`constructor`, `toString`, `__proto__`, ...) is an account label: it never selects\n"
                "a provider and only ever resolves through the registry or fails as unknown.\n"
                "Regression: `PROVIDER_KEYWORDS[\"constructor\"]` used to return the Object function."
            ),
            decls=routing_defs(),
            hyps=[("the head is an inherited Object.prototype name", disj([f"(= head {smt_string(k)})" for k in PROTOTYPE_KEYS]))],
            goal="(and (= provider (- 1)) (or (= route 0) (= route 1)))",
            sources=ROUTING_SOURCES,
            notes="The model's own-key lookup is itself checked structurally: the suite fails if\n`own` stops using Object.hasOwn or a table lookup stops going through `own`.",
            logic="QF_SLIA",
        )
    )
    ts.append(
        Theorem(
            name="routing_subscription_needs_no_key",
            claim=(
                f"A spec naming a subscription harness ({', '.join(SUBSCRIPTIONS)}) resolves to that harness\n"
                "(through a registered account if one exists, else the default CLI login) for every\n"
                "model suffix and environment: it can never fail for a missing model, key or base\n"
                "URL, and never reaches a key-billed backend."
            ),
            decls=routing_defs(),
            hyps=[("the head is a subscription keyword", disj([f"(= head {smt_string(s)})" for s in SUBSCRIPTIONS]))],
            goal="(and (or (= route 2) (= route 3)) (= (= route 2) providerAccount))",
            sources=ROUTING_SOURCES,
            logic="QF_SLIA",
        )
    )
    return ts


# --- Defaults, budgets, guards -------------------------------------------------


def misc_theorems() -> List[Theorem]:
    ts: List[Theorem] = []

    ts.append(
        Theorem(
            name="default_panel_capped_and_nonempty",
            claim=(
                f"defaultPanel returns between 1 and MAX_DEFAULT_PANEL = {MAX_PANEL} accounts whenever any\n"
                "account is registered, draws only from subscription accounts while one exists, and\n"
                "throws NoModelsError exactly when the registry is empty."
            ),
            decls=f"""; --- src/agents.ts defaultPanel ---
(declare-const accounts Int)  ; listAccounts().length
(declare-const subs Int)      ; accounts whose provider is in SUBSCRIPTION_PROVIDERS
(define-fun pool () Int (ite (> subs 0) subs accounts))
(define-fun throws () Bool (= pool 0))
(define-fun size () Int (ite (< pool {MAX_PANEL}) pool {MAX_PANEL}))  ; pool.slice(0, MAX_DEFAULT_PANEL).length
(define-fun apiAccountsUsed () Int (ite (> subs 0) 0 size))""",
            hyps=[("subscription accounts are a subset of all accounts", "(and (<= 0 subs) (<= subs accounts))")],
            goal=conj(
                [
                    "(= throws (= accounts 0))",
                    f"(=> (not throws) (and (<= 1 size) (<= size {MAX_PANEL}) (<= size accounts)))",
                    "(=> (> subs 0) (and (<= size subs) (= apiAccountsUsed 0)))",
                ]
            ),
            sources=[R_DEFAULT_PANEL, R_MAX_PANEL],
            logic="QF_LIA",
        )
    )

    present = [f"present_{i}" for i in range(len(JUDGE_ORDER))]
    chosen = "(- 1)"
    for i in reversed(range(len(JUDGE_ORDER))):
        chosen = f"(ite present_{i} {i} {chosen})"
    legend = ", ".join(f"{i} = {p}" for i, p in enumerate(JUDGE_ORDER))
    no_better = [
        f"(=> (= chosen {i}) (and present_{i} (not (or {' '.join(present[:i])}))))" if i else "(=> (= chosen 0) present_0)"
        for i in range(len(JUDGE_ORDER))
    ]
    ts.append(
        Theorem(
            name="default_judge_first_present_in_priority",
            claim=(
                "defaultJudge picks the first registered provider in its priority order\n"
                f"({' > '.join(JUDGE_ORDER)}):\n"
                "the chosen provider is registered, no higher-priority provider is, a registered\n"
                "claude-code account always wins, and the loop finds a judge whenever any account\n"
                "exists (the trailing `accounts[0]` fallback is unreachable)."
            ),
            decls="; --- src/agents.ts defaultJudge ---\n"
            + f"; present_i: an account of provider i is registered. {legend}\n"
            + "\n".join(f"(declare-const {p} Bool)" for p in present)
            + f"\n; the `for (const provider of order)` loop: index of the provider returned, -1 = fell through\n(define-fun chosen () Int\n  {chosen})",
            hyps=[("at least one account is registered", disj(present))],
            goal=conj(["(not (= chosen (- 1)))", "(=> present_0 (= chosen 0))"] + no_better),
            sources=[R_DEFAULT_JUDGE, R_ACCOUNT_CLASSES],
            notes="That `order` lists every ACCOUNT_CLASSES provider exactly once is checked structurally\nwhen this file is generated; the suite fails if it does not.",
            logic="QF_LIA",
        )
    )

    calls_max = (MAX_PANEL + 2) * (RETRIES + 1)
    fusions = 2 + 2 * MAX_ITERS
    ts.append(
        Theorem(
            name="fusion_call_budget",
            claim=(
                f"With the default panel cap ({MAX_PANEL}) and DEFAULT_RETRIES = {RETRIES}, one fusion makes at most\n"
                f"{calls_max} model calls, and a whole durable run (plan + implement + {MAX_ITERS} review/fix pairs =\n"
                f"{fusions} fusions) at most {fusions * calls_max}. smithers' own default is unbounded retries; these\n"
                "ceilings exist only because fuseWith/buildPipeline pass `retries` to every task."
            ),
            decls=f"""; --- src/fusion.ts fuseWith / src/pipeline.ts buildPipeline ---
(declare-const panel Int)       ; panel members
(declare-const iterations Int)  ; review->fix iterations the run used
; attempts per task = DEFAULT_RETRIES + 1 = {RETRIES + 1}
(define-fun tasks () Int (+ panel 2))                    ; panelists + judge + synthesizer
(define-fun fusionCalls () Int (* tasks {RETRIES + 1}))
(define-fun fusions () Int (+ 2 (* 2 iterations)))       ; plan, implement, review/fix per iteration
(define-fun runCalls () Int (* fusions {calls_max}))""",
            hyps=[
                ("the panel is non-empty and within the default cap", f"(and (<= 1 panel) (<= panel {MAX_PANEL}))"),
                ("the run used at most MAX_REVIEW_ITERATIONS iterations", f"(and (<= 0 iterations) (<= iterations {MAX_ITERS}))"),
            ],
            goal=conj(
                [
                    f"(<= fusionCalls {calls_max})",
                    f"(<= fusions {fusions})",
                    f"(<= runCalls {fusions * calls_max})",
                    "(>= fusionCalls 9)",
                ]
            ),
            sources=[R_FUSE_WITH, R_BUILD_PIPELINE, R_RETRIES, R_MAX_PANEL, R_MAX_ITERS],
            notes="Assumes smithers runs a task with `retries: r` at most r + 1 times (the semantics\ndocumented at DEFAULT_RETRIES). `iterations <= MAX_REVIEW_ITERATIONS` is proved in\nengine_iteration_and_lgtm_consistent.",
            logic="QF_LIA",
        )
    )

    fusion_ms = 3 * (RETRIES + 1) * TIMEOUT_MS
    ts.append(
        Theorem(
            name="pipeline_time_budget_fits_safe_integer",
            claim=(
                f"Worst-case agent time is bounded: one fusion <= {fusion_ms} ms (3 sequential stages x\n"
                f"{RETRIES + 1} attempts x DEFAULT_TIMEOUT_MS = {TIMEOUT_MS}), a whole durable run <= {fusions * fusion_ms} ms.\n"
                "Every such sum stays far below 2^53, so the millisecond arithmetic is exact in\n"
                "JavaScript numbers."
            ),
            decls=f"""; --- src/fusion.ts DEFAULT_RETRIES / DEFAULT_TIMEOUT_MS ---
(declare-const stageMs_panel Int)  ; wall-clock of the parallel panel stage (maxConcurrency = panel.length)
(declare-const stageMs_judge Int)
(declare-const stageMs_synth Int)
(declare-const fusionsRun Int)
(define-fun perTaskMax () Int (* (+ {RETRIES} 1) {TIMEOUT_MS}))
(define-fun fusionMs () Int (+ stageMs_panel stageMs_judge stageMs_synth))""",
            hyps=[
                (
                    "each stage ends within retries + 1 attempts of at most timeoutMs",
                    "(and (<= 0 stageMs_panel perTaskMax) (<= 0 stageMs_judge perTaskMax) (<= 0 stageMs_synth perTaskMax))",
                ),
                ("the run executes at most 2 + 2 * MAX_REVIEW_ITERATIONS fusions", f"(and (<= 0 fusionsRun) (<= fusionsRun {fusions}))"),
            ],
            goal=conj(
                [
                    f"(<= fusionMs {fusion_ms})",
                    f"(<= (* {fusions} {fusion_ms}) {fusions * fusion_ms})",
                    f"(< (* {fusions} {fusion_ms}) 9007199254740992)",
                    f"(=> (= fusionsRun {fusions}) (<= (* fusionsRun {fusion_ms}) {fusions * fusion_ms}))",
                ]
            ),
            sources=[R_FUSE_WITH, R_BUILD_PIPELINE, R_RETRIES, R_TIMEOUT, R_MAX_ITERS],
            notes="Counts agent execution only; scheduler backoff between retries is not modeled.",
            logic="QF_LIA",
        )
    )

    metachars = [";", "'", '"', " ", "(", ")", "-", "`", ",", ".", "*", "/", "\\", "=", "%", "\n", "\t", "\x00"]

    def re_char(c: str) -> str:
        return f'(str.to_re "\\u{{{ord(c):x}}}")'

    ts.append(
        Theorem(
            name="table_name_guard_blocks_sql_metacharacters",
            claim=(
                f"Every table name assertSafeTableName accepts ({TABLE_REGEX_SOURCE}) is non-empty and\n"
                "contains none of the characters that could end the identifier or start another SQL\n"
                "token: quotes, backtick, space, tab, newline, NUL, `;` `(` `)` `-` `,` `.` `*` `/` `\\` `=` `%`.\n"
                "readOutputs interpolates only such names into its SELECT."
            ),
            decls=f"""; --- src/outputs.ts assertSafeTableName: {TABLE_REGEX_SOURCE} ---
(declare-const table String)
(define-fun letter () RegLan (re.union (re.range "A" "Z") (re.range "a" "z") (str.to_re "_")))
(define-fun safe () RegLan (re.++ letter (re.* (re.union letter (re.range "0" "9")))))
(define-fun metachar () RegLan (re.union {' '.join(re_char(c) for c in metachars)}))""",
            hyps=[("the guard accepts the table name", "(str.in_re table safe)")],
            goal="(and (>= (str.len table) 1)\n    (not (str.in_re table (re.inter safe (re.++ re.all metachar re.all)))))",
            sources=[R_TABLE_GUARD, R_READ_OUTPUTS],
            notes="That readOutputs calls the guard before opening the database is checked structurally.",
            logic="QF_SLIA",
        )
    )

    ts.append(
        Theorem(
            name="schema_fail_fast_rejects_unrecoverable_output",
            claim=(
                "For a structured (object/array) task output under an output schema, the fail-fast\n"
                "wrapper has exactly two outcomes: replace the output with a schema-valid recovered\n"
                "value, or throw the non-retryable INVALID_OUTPUT error. It never passes an\n"
                "unvalidated structured output through to smithers, never throws on a recoverable\n"
                "one, and `_output` takes precedence over `output`."
            ),
            decls="""; --- src/fusion.ts schemaFailFastAgent / structuredOutputFromResult ---
(declare-const hasSchema Bool)         ; args.outputSchema has a safeParse
(declare-const hasUnderscore Bool)     ; result._output is neither undefined nor null
(declare-const hasOutput Bool)         ; result.output is neither undefined nor null
(declare-const candidate Bool)         ; isStructuredFailFastCandidate(value): an object or array
(declare-const recovers Bool)          ; safeCoerce(schema, value) !== undefined
(declare-const recoveredValid Bool)    ; the schema accepts the value safeCoerce returned
; field read: 0 = none, 1 = `_output`, 2 = `output`
(define-fun field () Int (ite hasUnderscore 1 (ite hasOutput 2 0)))
(define-fun present () Bool (not (= field 0)))
(define-fun guarded () Bool (and hasSchema present candidate))
; outcome: 0 = result returned untouched, 1 = structured field replaced by the recovered value, 2 = throw
(define-fun outcome () Int (ite guarded (ite recovers 1 2) 0))
(define-fun replacedField () Int (ite (= outcome 1) field 0))""",
            hyps=[("safeCoerce only returns schema-valid data (fuzzed: test/fuzz/coerce.fuzz.ts)", "(=> recovers recoveredValid)")],
            goal=conj(
                [
                    "(=> guarded (or (= outcome 2) (and (= outcome 1) recoveredValid)))",
                    "(= (= outcome 2) (and guarded (not recovers)))",
                    "(=> hasUnderscore (= field 1))",
                    "(=> (= outcome 1) (= replacedField field))",
                    "(=> (not hasSchema) (= outcome 0))",
                ]
            ),
            sources=[R_FAIL_FAST, R_STRUCTURED, R_CANDIDATE, R_SAFE_COERCE],
            notes="A decision-table transcription: its value is the source pin. Any edit to the wrapper,\nthe field precedence, or safeCoerce fails the suite until this model is re-reviewed.",
            logic="QF_LIA",
        )
    )

    ts.append(
        Theorem(
            name="fuse_result_is_schema_validated",
            claim=(
                "fuseWith returns only when the synthesizer row exists and coerces to the requested\n"
                "schema; otherwise it throws FusionError. A returned result therefore always carries\n"
                "a schema-valid output, a schema-valid judgment (the judge's, or the empty fallback),\n"
                "and only schema-valid panel rows. Failed panelists and a failed judge degrade the\n"
                "result; a failed synthesizer never does so silently."
            ),
            decls="""; --- src/fusion.ts fuseWith (after the run) ---
(declare-const outputRow Bool)        ; loadOutputs(...).synthesis.at(-1) !== undefined
(declare-const packed Bool)           ; strict or open object stored in a payload column
(declare-const payloadCoerces Bool)   ; coerceToSchema(schema, outputRow.payload) succeeds
(declare-const flatCoerces Bool)      ; coerceToSchema(schema, outputRow) succeeds
(define-fun outputCoerces () Bool (ite packed payloadCoerces flatCoerces))
(declare-const outputValid Bool)      ; the schema accepts the value coerceToSchema returned
(declare-const judgmentRow Bool)      ; loadOutputs(...).judgment.at(-1) !== undefined
(declare-const judgmentRecovers Bool) ; safeCoerce(judgment, row) !== undefined
(declare-const judgmentValid Bool)    ; the judgment schema accepts the recovered row
(declare-const emptyJudgmentValid Bool)
(declare-const panelRowRecovers Bool) ; safeCoerce(panelResponse, row) !== undefined, for an arbitrary row
(declare-const panelRowValid Bool)
(define-fun returns () Bool (and outputRow outputCoerces))
(define-fun throwsFusionError () Bool (not returns))
(define-fun usesJudgeRow () Bool (and judgmentRow judgmentRecovers))
(define-fun resultJudgmentValid () Bool (ite usesJudgeRow judgmentValid emptyJudgmentValid))
(define-fun panelRowKept () Bool panelRowRecovers)""",
            hyps=[
                ("coerceToSchema returns schema-valid data or throws", "(=> outputCoerces outputValid)"),
                ("safeCoerce returns schema-valid data or undefined", "(and (=> judgmentRecovers judgmentValid) (=> panelRowRecovers panelRowValid))"),
                ("the empty judgment satisfies the judgment schema (test/unit/schemas.test.ts)", "emptyJudgmentValid"),
            ],
            goal=conj(
                [
                    "(=> returns (and outputValid resultJudgmentValid))",
                    "(=> panelRowKept panelRowValid)",
                    "(=> (not outputRow) throwsFusionError)",
                    "(=> (not outputCoerces) throwsFusionError)",
                    "(=> (and packed (not payloadCoerces)) throwsFusionError)",
                    "(=> (and (not packed) (not flatCoerces)) throwsFusionError)",
                    "(=> (and outputRow outputCoerces (not judgmentRow)) returns)",
                ]
            ),
            sources=[R_FUSE_WITH, R_STORAGE, R_COERCE, R_SAFE_COERCE],
            notes="A decision-table transcription: its value is the source pin on fuseWith and the coercers.",
            logic="QF_LIA",
        )
    )
    return ts


def all_theorems() -> List[Theorem]:
    return run_theorems() + routing_theorems() + misc_theorems()


# ---------------------------------------------------------------------------
# Pins
# ---------------------------------------------------------------------------


def pinned_refs(theorems: Sequence[Theorem]) -> List[SourceRef]:
    refs: Dict[str, SourceRef] = {}
    for theorem in theorems:
        for ref in theorem.sources:
            refs[ref.key] = ref
    return [refs[key] for key in sorted(refs)]


def current_pins(theorems: Sequence[Theorem]) -> Dict[str, str]:
    return {ref.key: span_hash(ref) for ref in pinned_refs(theorems)}


def check_pins(theorems: Sequence[Theorem]) -> List[str]:
    if not PINS_FILE.exists():
        return [f"{PINS_FILE.relative_to(REPO)} is missing (create it with --update-pins after reviewing the models)"]
    try:
        stored = json.loads(PINS_FILE.read_text())
    except json.JSONDecodeError as exc:
        return [f"{PINS_FILE.relative_to(REPO)} is not valid JSON: {exc}"]
    if not isinstance(stored, dict):
        return [f"{PINS_FILE.relative_to(REPO)} must be a JSON object"]
    errors: List[str] = []
    actual = current_pins(theorems)
    for key, digest in actual.items():
        if key not in stored:
            errors.append(f"pin missing for {key} (current {digest})")
        elif stored[key] != digest:
            errors.append(
                f"SOURCE DRIFT {key}: pinned {stored[key]}, source is now {digest}. "
                "Re-review every SMT model that cites it, then run --update-pins."
            )
    for key in stored:
        if key not in actual:
            errors.append(f"stale pin {key}: no theorem cites it")
    return errors


# ---------------------------------------------------------------------------
# Generation and solving
# ---------------------------------------------------------------------------


def expected_files(theorems: Sequence[Theorem]) -> Dict[Path, str]:
    files: Dict[Path, str] = {}
    for theorem in theorems:
        files[PROOFS / f"{theorem.name}.smt2"] = theorem.render(vacuity=False)
        if theorem.hyps:
            files[VACUITY / f"{theorem.name}.smt2"] = theorem.render(vacuity=True)
    return files


def write_files(files: Dict[Path, str]) -> None:
    VACUITY.mkdir(parents=True, exist_ok=True)
    for stale in list(PROOFS.glob("*.smt2")) + list(VACUITY.glob("*.smt2")):
        if stale not in files:
            stale.unlink()
    for path, text in files.items():
        path.write_text(text)


def check_files(files: Dict[Path, str]) -> List[str]:
    errors: List[str] = []
    for path, text in files.items():
        rel = path.relative_to(REPO)
        if not path.exists():
            errors.append(f"{rel} is missing (run the suite without --check and commit the result)")
        elif path.read_text() != text:
            errors.append(f"{rel} differs from what the suite generates (stale or hand-edited)")
    for found in list(PROOFS.glob("*.smt2")) + list(VACUITY.glob("*.smt2")):
        if found not in files:
            errors.append(f"{found.relative_to(REPO)} is not generated by the suite")
    return errors


def solve(path: Path, timeout: int) -> Tuple[str, float, str]:
    start = time.time()
    try:
        proc = subprocess.run(
            ["z3", f"-T:{timeout}", str(path)], capture_output=True, text=True, timeout=timeout + 30
        )
    except subprocess.TimeoutExpired:
        return "timeout", time.time() - start, ""
    lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    answer = lines[0] if lines else "no-output"
    detail = "" if answer in ("sat", "unsat") else (proc.stdout + proc.stderr).strip()[:300]
    return answer, time.time() - start, detail


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="do not write; fail if committed proofs differ")
    parser.add_argument("--update-pins", action="store_true", help="refresh pins after model review by an agent or maintainer")
    parser.add_argument("--no-solve", action="store_true", help="generate and check pins only")
    parser.add_argument("--timeout", type=int, default=120, help="per-query solver timeout in seconds")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()

    failures: List[str] = list(structural_checks())
    theorems = all_theorems()
    names = [t.name for t in theorems]
    if len(set(names)) != len(names):
        failures.append("duplicate theorem names")
    files = expected_files(theorems)

    if args.update_pins:
        PINS_FILE.write_text(json.dumps(current_pins(theorems), indent=2, sort_keys=True) + "\n")
        print(f"wrote {PINS_FILE.relative_to(REPO)} ({len(current_pins(theorems))} pins)")

    if args.check:
        failures += check_files(files)
    else:
        write_files(files)
    failures += check_pins(theorems)

    main_files = [p for p in files if p.parent == PROOFS]
    vacuity_files = [p for p in files if p.parent == VACUITY]
    print(
        f"smt suite: {len(main_files)} theorems, {len(vacuity_files)} vacuity checks, "
        f"{len(current_pins(theorems))} source pins, MAX_REVIEW_ITERATIONS={MAX_ITERS}"
    )

    solved = 0
    if not args.no_solve:
        if shutil.which("z3") is None:
            failures.append("z3 not found on PATH (the suite fails closed without a solver)")
        else:
            version = subprocess.run(["z3", "--version"], capture_output=True, text=True).stdout.strip()
            print(f"solver: {version}")
            with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
                results = list(pool.map(lambda p: (p, *solve(p, args.timeout)), sorted(files)))
            for path, answer, seconds, detail in results:
                want = "sat" if path.parent == VACUITY else "unsat"
                ok = answer == want
                solved += ok
                rel = path.relative_to(PROOFS)
                print(f"  {'ok  ' if ok else 'FAIL'} {str(rel):62s} {answer:8s} (want {want}) {seconds:6.2f}s")
                if not ok:
                    failures.append(f"{rel}: solver answered `{answer}`, expected `{want}` {detail}")

    if failures:
        print(f"\nFAILED ({len(failures)}):")
        for failure in failures:
            print(f"  - {failure}")
        return 1
    if args.no_solve:
        print("OK: proofs generated and pins match (solver not run)")
    else:
        print(f"OK: {solved}/{len(files)} queries answered as expected; {len(current_pins(theorems))} pins match")
    return 0


if __name__ == "__main__":
    sys.exit(main())
