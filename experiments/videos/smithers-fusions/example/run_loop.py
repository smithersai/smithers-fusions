#!/usr/bin/env python3
"""Run the tutorial end to end with the unmodified CLI and record it.

  python3 run_loop.py --work NEW_DIR [--out ../data/loop.json]

Every command is a separate OS process. The panel is panel_server.ts on
loopback. HOME points at an empty directory inside --work, so no real account
registry is read.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
SESSION = "sf-demo"
GRACE_S = 5  # how long a command may take to exit after printing its JSON


def parsed(path: Path):
    """(result, text printed before it), or None while the document is incomplete.

    At this commit a command that approves a gate prints one log entry on stdout
    before its --json document, so the document is located, not assumed first.
    """
    text = path.read_text()
    for m in re.finditer(r"^\{$", text, re.M):
        try:
            return json.loads(text[m.start():]), text[: m.start()].strip()
        except ValueError:
            continue
    return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True, type=Path)
    ap.add_argument("--out", type=Path, default=HERE.parent / "data" / "loop.json")
    a = ap.parse_args()
    work = a.work.resolve()
    work.mkdir(parents=True)  # refuses to reuse a directory
    (work / "home").mkdir()
    target = work / "limiter.ts"
    server = subprocess.Popen(["bun", str(HERE / "panel_server.ts"), str(target)],
                              stdout=subprocess.PIPE, text=True)
    port = server.stdout.readline().strip()
    env = {**os.environ, "HOME": str(work / "home"), "SMITHERS_FUSIONS_DIR": str(work / "runs"),
           "SMITHERS_LOG_LEVEL": "none", "DO_NOT_TRACK": "1", "NO_PROXY": "127.0.0.1",
           "OPENAI_BASE_URL": f"http://127.0.0.1:{port}/v1", "OPENAI_API_KEY": "local-dummy"}
    steps = []

    def cli(*args: str) -> dict:
        out_path = work / f"{len(steps):02d}-{args[0]}.json"
        with out_path.open("w") as out, out_path.with_suffix(".err").open("w") as err:
            p = subprocess.Popen(["bun", str(REPO / "src" / "bin.ts"), *args, "--json"], env=env,
                                 cwd=work, stdin=subprocess.DEVNULL, stdout=out, stderr=err)
            deadline = time.monotonic() + 120
            while p.poll() is None and parsed(out_path) is None and time.monotonic() < deadline:
                time.sleep(0.05)
            try:
                p.wait(GRACE_S)
                exited = True
            except subprocess.TimeoutExpired:
                exited = False
                p.terminate()
                p.wait(20)
        result = parsed(out_path)
        if result is None or (exited and p.returncode):
            raise SystemExit(f"{args} failed; see {out_path}")
        data, noise = result
        steps.append({"kind": "cli", "args": list(args), "exitedOnItsOwn": exited,
                      "logBeforeJson": bool(noise), "output": data})
        return data

    def accept() -> int:
        p = subprocess.run(["bun", str(HERE / "accept.ts"), str(target)], cwd=work,
                           capture_output=True, text=True, timeout=60)
        steps.append({"kind": "accept", "exit": p.returncode, "lines": p.stdout.strip().splitlines()})
        return p.returncode

    def expect(ok: bool, what: str) -> None:
        if not ok:
            raise SystemExit(f"UNEXPECTED: {what}")

    s = ("--session", SESSION)
    try:
        cli("plan", "add rate limiting", "--panel", "compat:burst,compat:refill,compat:idle",
            "--judge", "compat:referee", *s)
        cli("implement", *s)
        shutil.copy(HERE / "limiter_v1.ts", target)  # the caller applies the edit
        expect(accept() == 1, "the first draft must fail its acceptance check")
        first = cli("review", *s)
        expect(first["lgtm"] is False and len(first["verdict"]["issues"]) == 1, "review 1 must find one issue")
        cli("fix", *s)
        shutil.copy(HERE / "limiter_v2.ts", target)
        expect(accept() == 0, "the fixed file must pass")
        second = cli("review", *s)
        expect(second["lgtm"] is True and second["phase"] == "done", "review 2 must be LGTM")
        final = cli("status", *s)
        expect((final["phase"], final["status"], final["lgtm"]) == ("done", "finished", True), "final status")
    finally:
        server.terminate()
        server.wait(10)
    a.out.write_text(json.dumps({"session": SESSION, "graceSeconds": GRACE_S, "steps": steps}, indent=1) + "\n")
    print(f"OK {len(steps)} steps; phase={final['phase']} lgtm={final['lgtm']}")


if __name__ == "__main__":
    main()
