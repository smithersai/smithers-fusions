#!/usr/bin/env python3
"""Enforce a complete, up-to-date safety audit in SAFETY.md.

Run from the repository root:

    python3 scripts/check-safety-audit.py              # exit 0 or 1
    python3 scripts/check-safety-audit.py --stats      # coverage and proof-tier summary
    python3 scripts/check-safety-audit.py --dump-json  # machine-readable scan output
    python3 scripts/check-safety-audit.py --scaffold   # registry rows for unaudited scopes
    python3 scripts/check-safety-audit.py --self-test  # embedded regression tests

What this linter enforces
-------------------------
1. Every production TypeScript file under `src/` is lexically scanned (comments
   and string contents are blanked first, so a word in a comment never counts).
2. Every safety-relevant operation is extracted and grouped by
   `(file, scope)`, where the scope is the enclosing top-level function, class
   method or module-level constant. The operation classes are:

     fs-write   mkdirSync / rmSync / unlinkSync / writeFileSync
     fs-read    existsSync / readFileSync
     sqlite     new Database(...) / .query(...) / .exec(...)
     durable    runWorkflow / approveNode / denyNode / loadOutputs / createSmithers
     env        process.env and env.<VAR> reads
     secret     apiKey handling
     agent      construction of a model agent (new <X>Agent / new Ctor / new SubCtor)
     json       JSON.parse / JSON.stringify of untrusted values
     cast       `as unknown as`, `as never`, `as any`, `: any`, `<any>` type escapes
     swallow    a `catch` block that discards the error
     dynamic    Proxy / Reflect / Object.hasOwn / Object.fromEntries on untrusted keys
     sql        a SQL statement assembled by string interpolation
     process    process.exit / process.cwd / process.stdout
     random     crypto.randomUUID

3. Every scanned `(file, scope)` must appear in `SAFETY.md` between
   `<!-- SAFETY_AUDIT_REGISTRY_START -->` and `<!-- SAFETY_AUDIT_REGISTRY_END -->`
   with:
     - an exact matching operation signature (so adding even ONE new cast,
       file write or env read inside an existing function fails CI),
     - no stale or duplicate entries,
     - at least one proof tier out of `[FV]`, `[FUZZ]`, `[TEST]`, and always `[ARG]`,
     - a substantive English safety argument (at least 40 characters),
     - an existing on-disk file for every evidence path, and, for `path::name`
       evidence, the name occurring in that file.
4. The totals in the summary block between `<!-- SAFETY_AUDIT_SUMMARY_START -->`
   and `<!-- SAFETY_AUDIT_SUMMARY_END -->` must equal the computed ones.
"""

from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import tempfile
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

REGISTRY_START = "<!-- SAFETY_AUDIT_REGISTRY_START -->"
REGISTRY_END = "<!-- SAFETY_AUDIT_REGISTRY_END -->"
SUMMARY_START = "<!-- SAFETY_AUDIT_SUMMARY_START -->"
SUMMARY_END = "<!-- SAFETY_AUDIT_SUMMARY_END -->"

SCAN_DIR = "src"
TIERS = ("FV", "FUZZ", "TEST", "ARG")
MIN_ARGUMENT_CHARS = 40

# (class, regex over comment/string-blanked code)
OPERATIONS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("fs-write", re.compile(r"\b(?:mkdirSync|rmSync|unlinkSync|writeFileSync)\s*\(")),
    ("fs-read", re.compile(r"\b(?:existsSync|readFileSync)\s*\(")),
    ("sqlite", re.compile(r"\bnew\s+Database\s*\(|\.(?:query|exec)\s*\(")),
    ("durable", re.compile(r"\b(?:runWorkflow|runWorkflowLite|approveNode|denyNode|decide|loadOutputs|createSmithers|createSmithersLite)\s*\(")),
    ("env", re.compile(r"\bprocess\.env\b|\benv\.[A-Z][A-Z0-9_]*\b")),
    ("secret", re.compile(r"\bapiKey\b")),
    ("agent", re.compile(r"\bnew\s+(?:[A-Za-z]*Agent|Ctor|SubCtor)\s*\(")),
    ("json", re.compile(r"\bJSON\.(?:parse|stringify)\s*\(")),
    ("cast", re.compile(r"\bas\s+unknown\s+as\b|\bas\s+never\b|\bas\s+any\b|:\s*any\b|<any>")),
    ("swallow", re.compile(r"\bcatch\s*\{")),
    ("dynamic", re.compile(r"\bnew\s+Proxy\s*\(|\bReflect\.\w+\s*\(|\bObject\.(?:hasOwn|fromEntries)\s*\(")),
    ("process", re.compile(r"\bprocess\.(?:exit|cwd|stdout|stderr|argv)\b")),
    ("random", re.compile(r"\bcrypto\.randomUUID\s*\(")),
)
# Matched on the ORIGINAL text (the statement lives inside a template literal).
SQL_INTERPOLATION = re.compile(r"`\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|DROP)\b[^`]*\$\{", re.I)

TOP_DECL = re.compile(
    r"^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|type|interface|enum)\s+([A-Za-z_$][\w$]*)"
)
METHOD_DECL = re.compile(
    r"^\s+(?:(?:private|public|protected|static|readonly|async|override)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\("
)
NOT_METHODS = {"if", "for", "while", "switch", "catch", "return", "function", "await", "new", "throw", "typeof"}


def blank_noncode(text: str) -> str:
    """Replace comments and string/template text with spaces, keeping offsets and newlines.

    Code inside a template literal's `${...}` stays visible.
    """
    out = list(text)
    i = 0
    n = len(text)

    def blank(start: int, end: int) -> None:
        for k in range(start, min(end, n)):
            if out[k] != "\n":
                out[k] = " "

    def scan_code(i: int, until_brace: bool) -> int:
        depth = 0
        while i < n:
            c = text[i]
            if text.startswith("//", i):
                end = text.find("\n", i)
                end = n if end == -1 else end
                blank(i, end)
                i = end
                continue
            if text.startswith("/*", i):
                end = text.find("*/", i)
                end = n if end == -1 else end + 2
                blank(i, end)
                i = end
                continue
            if c in "'\"":
                j = i + 1
                while j < n and text[j] != c and text[j] != "\n":
                    j += 2 if text[j] == "\\" else 1
                blank(i + 1, j)
                i = j + 1
                continue
            if c == "`":
                i = scan_template(i + 1)
                continue
            if until_brace:
                if c == "{":
                    depth += 1
                elif c == "}":
                    if depth == 0:
                        return i + 1
                    depth -= 1
            i += 1
        return i

    def scan_template(i: int) -> int:
        start = i
        while i < n:
            c = text[i]
            if c == "\\":
                i += 2
                continue
            if c == "`":
                blank(start, i)
                return i + 1
            if c == "$" and text[i + 1 : i + 2] == "{":
                blank(start, i)
                i = scan_code(i + 2, True)
                start = i
                continue
            i += 1
        blank(start, i)
        return i

    scan_code(0, False)
    return "".join(out)


def scan_source(text: str) -> dict[str, dict[str, int]]:
    """Return {scope: {operation class: count}} for one TypeScript file."""
    code = blank_noncode(text)
    result: dict[str, dict[str, int]] = collections.defaultdict(lambda: collections.defaultdict(int))
    depth = 0
    top = "<module>"
    top_is_class = False
    method = ""
    raw_lines = text.split("\n")
    for index, line in enumerate(code.split("\n")):
        if depth == 0:
            m = TOP_DECL.match(line)
            if m:
                top = m.group(1)
                top_is_class = bool(re.match(r"^(?:export\s+)?(?:default\s+)?class\b", line))
                method = ""
            elif line.strip() and not line.startswith((" ", "\t", ")", "}", "]")):
                if not re.match(r"^(?:import|export)\b", line):
                    top = "<module>"
                    top_is_class = False
                    method = ""
        elif depth == 1 and top_is_class:
            m = METHOD_DECL.match(line)
            if m and m.group(1) not in NOT_METHODS:
                method = m.group(1)
        scope = f"{top}.{method}" if top_is_class and method else top
        for name, pattern in OPERATIONS:
            hits = len(pattern.findall(line))
            if hits:
                result[scope][name] += hits
        if SQL_INTERPOLATION.search(raw_lines[index]):
            result[scope]["sql"] += 1
        depth += line.count("{") - line.count("}")
        if depth < 0:
            depth = 0
    return {scope: dict(ops) for scope, ops in result.items()}


def format_signature(ops: dict[str, int]) -> str:
    return ", ".join(f"{name}:{count}" for name, count in sorted(ops.items()))


def parse_signature(sig: str) -> dict[str, int] | None:
    ops: dict[str, int] = {}
    for part in sig.split(","):
        m = re.fullmatch(r"\s*([a-z-]+):(\d+)\s*", part)
        if not m:
            return None
        ops[m.group(1)] = int(m.group(2))
    return ops


def scan_repo(repo: pathlib.Path) -> dict[tuple[str, str], dict[str, int]]:
    found: dict[tuple[str, str], dict[str, int]] = {}
    for path in sorted((repo / SCAN_DIR).rglob("*.ts")):
        rel = path.relative_to(repo).as_posix()
        if rel.endswith(".d.ts") or rel.endswith(".test.ts"):
            continue
        for scope, ops in scan_source(path.read_text()).items():
            found[(rel, scope)] = ops
    return found


def extract_section(text: str, start: str, end: str) -> str | None:
    a = text.find(start)
    b = text.find(end)
    if a == -1 or b == -1 or b < a:
        return None
    return text[a + len(start) : b]


def parse_table_rows(section: str) -> list[list[str]]:
    rows: list[list[str]] = []
    for line in section.splitlines():
        line = line.strip()
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in re.split(r"(?<!\\)\|", line.strip("|"))]
        if not cells or cells[0] in ("File", "Metric") or set(cells[0]) <= set("-: "):
            continue
        rows.append(cells)
    return rows


def unquote(cell: str) -> str:
    return cell.strip().strip("`").replace("\\|", "|")


def check_evidence(repo: pathlib.Path, cell: str) -> list[str]:
    errors: list[str] = []
    refs = re.findall(r"`([^`]+)`", cell)
    if not refs:
        return ["no evidence reference (expected at least one `path` or `path::name`)"]
    for ref in refs:
        path, _, name = ref.partition("::")
        target = repo / path
        if not target.is_file():
            errors.append(f"evidence path `{path}` does not exist")
        elif name and name not in target.read_text():
            errors.append(f"evidence `{ref}`: `{name}` does not occur in `{path}`")
    return errors


def check(repo: pathlib.Path, safety_md: pathlib.Path) -> tuple[list[str], dict[str, int]]:
    errors: list[str] = []
    stats: dict[str, int] = collections.defaultdict(int)
    scanned = scan_repo(repo)
    stats["files_scanned"] = len({p for p in (repo / SCAN_DIR).rglob("*.ts")})
    stats["files_with_operations"] = len({file for file, _ in scanned})
    stats["entries"] = len(scanned)
    stats["operations"] = sum(sum(ops.values()) for ops in scanned.values())
    if not safety_md.is_file():
        return [f"{safety_md.name} is missing"], stats
    text = safety_md.read_text()
    registry = extract_section(text, REGISTRY_START, REGISTRY_END)
    if registry is None:
        return [f"{safety_md.name}: registry markers {REGISTRY_START} / {REGISTRY_END} not found"], stats

    seen: set[tuple[str, str]] = set()
    for cells in parse_table_rows(registry):
        if len(cells) != 6:
            errors.append(f"registry row has {len(cells)} columns, expected 6: {cells[:2]}")
            continue
        file, scope, sig, tiers, evidence, argument = cells
        key = (unquote(file), unquote(scope))
        label = f"{key[0]} :: {key[1]}"
        if key in seen:
            errors.append(f"{label}: duplicate registry entry")
            continue
        seen.add(key)
        if key not in scanned:
            errors.append(f"{label}: STALE entry (no such scope with safety operations in the source)")
            continue
        declared = parse_signature(unquote(sig))
        if declared != scanned[key]:
            errors.append(
                f"{label}: DRIFT. SAFETY.md says `{unquote(sig)}`, source has `{format_signature(scanned[key])}`. "
                "Re-audit the scope and update its row."
            )
        tags = re.findall(r"\[([A-Z]+)\]", tiers)
        unknown = [t for t in tags if t not in TIERS]
        if unknown:
            errors.append(f"{label}: unknown proof tier(s) {unknown}")
        if "ARG" not in tags:
            errors.append(f"{label}: every entry needs [ARG]")
        if not any(t in tags for t in ("FV", "FUZZ", "TEST")):
            errors.append(f"{label}: needs at least one of [FV], [FUZZ], [TEST]")
        for tier in set(tags):
            stats[f"tier_{tier}"] += 1
        plain = re.sub(r"`[^`]*`", "", argument)
        if len(plain.strip()) < MIN_ARGUMENT_CHARS or re.search(r"\b(?:TODO|TBD|FIXME)\b", argument):
            errors.append(f"{label}: safety argument is missing, a placeholder, or under {MIN_ARGUMENT_CHARS} characters")
        for problem in check_evidence(repo, evidence):
            errors.append(f"{label}: {problem}")
    for key in sorted(scanned):
        if key not in seen:
            errors.append(
                f"{key[0]} :: {key[1]}: UNAUDITED. `{format_signature(scanned[key])}` has no SAFETY.md entry "
                "(run --scaffold for a row to fill in)."
            )

    summary = extract_section(text, SUMMARY_START, SUMMARY_END)
    if summary is None:
        errors.append(f"{safety_md.name}: summary markers not found")
    else:
        stated = {unquote(c[0]): c[1] for c in parse_table_rows(summary) if len(c) >= 2}
        for metric, value in summary_metrics(stats).items():
            if metric not in stated:
                errors.append(f"summary: metric `{metric}` is missing")
            elif re.sub(r"[*`\s]", "", stated[metric]) != str(value):
                errors.append(f"summary: `{metric}` says {stated[metric]}, computed {value}")
    return errors, dict(stats)


def summary_metrics(stats: dict[str, int]) -> dict[str, int]:
    return {
        "Production TypeScript files scanned": stats.get("files_scanned", 0),
        "Files with safety operations": stats.get("files_with_operations", 0),
        "Audited (file, scope) entries": stats.get("entries", 0),
        "Tracked safety operations": stats.get("operations", 0),
        "Entries with [FV]": stats.get("tier_FV", 0),
        "Entries with [FUZZ]": stats.get("tier_FUZZ", 0),
        "Entries with [TEST]": stats.get("tier_TEST", 0),
        "Entries with [ARG]": stats.get("tier_ARG", 0),
    }


class SelfTest(unittest.TestCase):
    SAMPLE = (
        'import { mkdirSync } from "node:fs";\n'
        "// mkdirSync( in a comment must not count\n"
        'const NOTE = "process.env in a string must not count";\n'
        "export function make(dir: string): void {\n"
        "  mkdirSync(dir);\n"
        "  const key = process.env.SECRET_KEY as unknown as string;\n"
        "}\n"
        "export class Engine {\n"
        "  open(path: string) {\n"
        "    try { return existsSync(path); } catch { return false; }\n"
        "  }\n"
        "}\n"
    )

    def test_scopes_and_counts(self) -> None:
        self.assertEqual(
            scan_source(self.SAMPLE),
            {"make": {"fs-write": 1, "env": 1, "cast": 1}, "Engine.open": {"fs-read": 1, "swallow": 1}},
        )

    def test_template_code_is_scanned_but_text_is_not(self) -> None:
        found = scan_source("function q(t: string) {\n  return db.query(`SELECT * FROM ${t} WHERE process.env`);\n}\n")
        self.assertEqual(found, {"q": {"sqlite": 1, "sql": 1}})

    def test_signature_round_trip(self) -> None:
        ops = {"cast": 2, "env": 1}
        self.assertEqual(parse_signature(format_signature(ops)), ops)
        self.assertIsNone(parse_signature("cast"))

    def _repo(self, registry_rows: str, source: str | None = None) -> tuple[list[str], dict[str, int]]:
        with tempfile.TemporaryDirectory() as tmp:
            repo = pathlib.Path(tmp)
            (repo / "src").mkdir()
            (repo / "src" / "a.ts").write_text(source or self.SAMPLE)
            (repo / "test").mkdir()
            (repo / "test" / "a.test.ts").write_text('test("make creates the directory", () => {});\n')
            (repo / "SAFETY.md").write_text(
                f"{SUMMARY_START}\n{SUMMARY_END}\n{REGISTRY_START}\n| File | Scope | Operations | Tiers | Evidence | Argument |\n"
                f"| --- | --- | --- | --- | --- | --- |\n{registry_rows}{REGISTRY_END}\n"
            )
            errors, stats = check(repo, repo / "SAFETY.md")
            return [e for e in errors if not e.startswith("summary:")], stats

    ROW_MAKE = (
        "| `src/a.ts` | `make` | `cast:1, env:1, fs-write:1` | [TEST] [ARG] | `test/a.test.ts::make creates the directory` | "
        "The directory comes from the caller and the key is only read, never logged or persisted. |\n"
    )
    ROW_OPEN = (
        "| `src/a.ts` | `Engine.open` | `fs-read:1, swallow:1` | [TEST] [ARG] | `test/a.test.ts` | "
        "A failed existence check means the run does not exist; nothing is hidden by the catch. |\n"
    )

    def test_complete_registry_passes(self) -> None:
        errors, stats = self._repo(self.ROW_MAKE + self.ROW_OPEN)
        self.assertEqual(errors, [])
        self.assertEqual(stats["entries"], 2)
        self.assertEqual(stats["operations"], 5)

    def test_new_operation_is_drift(self) -> None:
        errors, _ = self._repo(self.ROW_MAKE + self.ROW_OPEN, self.SAMPLE.replace("mkdirSync(dir);", "mkdirSync(dir); rmSync(dir);"))
        self.assertTrue(any("DRIFT" in e for e in errors), errors)

    def test_missing_entry_is_unaudited(self) -> None:
        errors, _ = self._repo(self.ROW_MAKE)
        self.assertTrue(any("UNAUDITED" in e and "Engine.open" in e for e in errors), errors)

    def test_stale_entry_fails(self) -> None:
        errors, _ = self._repo(self.ROW_MAKE + self.ROW_OPEN + self.ROW_OPEN.replace("Engine.open", "Engine.gone"))
        self.assertTrue(any("STALE" in e for e in errors), errors)

    def test_bad_evidence_and_short_argument_fail(self) -> None:
        row = "| `src/a.ts` | `make` | `cast:1, env:1, fs-write:1` | [TEST] [ARG] | `test/missing.test.ts` | ok |\n"
        errors, _ = self._repo(row + self.ROW_OPEN)
        self.assertTrue(any("does not exist" in e for e in errors), errors)
        self.assertTrue(any("safety argument" in e for e in errors), errors)
        row = self.ROW_MAKE.replace("make creates the directory", "no such test name")
        errors, _ = self._repo(row + self.ROW_OPEN)
        self.assertTrue(any("does not occur" in e for e in errors), errors)

    def test_arg_tier_is_mandatory(self) -> None:
        errors, _ = self._repo(self.ROW_MAKE.replace("[TEST] [ARG]", "[TEST]") + self.ROW_OPEN)
        self.assertTrue(any("needs [ARG]" in e for e in errors), errors)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stats", action="store_true")
    parser.add_argument("--dump-json", action="store_true")
    parser.add_argument("--scaffold", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(SelfTest)
        return 0 if unittest.TextTestRunner(verbosity=1).run(suite).wasSuccessful() else 1
    if args.dump_json:
        print(json.dumps({f"{f}::{s}": ops for (f, s), ops in sorted(scan_repo(REPO_ROOT).items())}, indent=2))
        return 0

    errors, stats = check(REPO_ROOT, REPO_ROOT / "SAFETY.md")
    if args.scaffold:
        for (file, scope), ops in sorted(scan_repo(REPO_ROOT).items()):
            print(f"| `{file}` | `{scope}` | `{format_signature(ops)}` | [TEST] [ARG] | `` | |")
        return 0
    if args.stats:
        for metric, value in summary_metrics(stats).items():
            print(f"| {metric} | **{value}** |")
    if errors:
        print(f"SAFETY AUDIT FAILED ({len(errors)} problem(s)):")
        for error in errors:
            print(f"  - {error}")
        return 1
    print(
        f"safety audit OK: {stats['entries']} (file, scope) entries, {stats['operations']} operations, "
        f"0 drift, 0 unaudited, 0 stale"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
