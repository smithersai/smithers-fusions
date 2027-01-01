#!/usr/bin/env python3
"""Rebuild data/state.json from primary sources: this repo's git history and the
public npm registry (anonymous GETs). Counts move, so the committed file keeps
the values shown in the video together with their fetch time.

  python3 collect_state.py [--out data/state.json]
"""
import argparse
import collections
import datetime
import json
import subprocess
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REG = "https://registry.npmjs.org"
# Found with registry searches "llm ensemble panel judge fusion" and
# "model fusion llm council"; kept when the package's own description names a
# multi-model panel, fusion or council for coding agents. Not exhaustive.
PEERS = ["pi-fusion", "amicus", "opencode-fusion", "@fusionkit/cli", "@maestrofrontier/frontier"]


def get(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=60) as r:
        return json.load(r)


def listing(name: str) -> dict:
    found = get(f"{REG}/-/v1/search?size=20&text={urllib.parse.quote(name)}")["objects"]
    o = next(x for x in found if x["package"]["name"] == name)
    return {"name": name, "version": o["package"]["version"], "published": o["package"]["date"][:10],
            "description": o["package"].get("description", ""),
            "monthly": o["downloads"]["monthly"], "weekly": o["downloads"]["weekly"],
            "dependents": int(o.get("dependents") or 0)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=HERE / "data" / "state.json")
    a = ap.parse_args()

    def git(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=HERE, check=True, capture_output=True, text=True).stdout

    dates = git("log", "--format=%ad", "--date=short").split()
    pkg = get(f"{REG}/smithers-fusions")
    state = {
        "fetchedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "head": git("rev-parse", "HEAD").strip(),
        "repoVersion": json.loads((HERE.parents[2] / "package.json").read_text())["version"],
        "npmLatest": pkg["dist-tags"]["latest"],
        "npmVersions": {v: t[:10] for v, t in pkg["time"].items() if v[0].isdigit()},
        "commitsByDate": dict(sorted(collections.Counter(dates).items())),
        "self": listing("smithers-fusions"),
        "peers": [listing(p) for p in PEERS],
    }
    a.out.write_text(json.dumps(state, indent=1) + "\n")
    print(json.dumps(state, indent=1))


if __name__ == "__main__":
    main()
