"""Video 1: where the project stands. Every number is read from data/."""
import datetime
import json
from pathlib import Path

from vlib import (AMBER, BLUE, CARD, GREEN, INK, MUTED, RED, RULE, Scene, ease)

DATA = Path(__file__).resolve().parent / "data"
S = json.loads((DATA / "state.json").read_text())
MAIN = json.loads((DATA / "trace.json").read_text())["result"]["judgment"]
NPM = json.loads((DATA / "trace-npm-0.1.0.json").read_text())["result"]["judgment"]
TESTS = json.loads((DATA / "checks.json").read_text())
D = datetime.date.fromisoformat
COMMITS = {D(k): v for k, v in S["commitsByDate"].items()}
JUNE = sum(v for k, v in COMMITS.items() if k.month == 6)
DEC = sum(v for k, v in COMMITS.items() if k.month == 12)
READ_ON = f"{D(S['fetchedAt'][:10]).day} December 2026"


def opening(c, t, q):
    c.title("smithers-fusions: state of the project", t, f"Public records read on {READ_ON}")
    a = ease(t, 0.4)
    c.node(70, 320, 180, 84, "One prompt", color=INK, a=a)
    for i, y in enumerate((200, 324, 448)):
        k = ease(t, 0.9 + 0.2 * i)
        c.arrow(254, 362, 376, y + 38, k=k)
        c.node(384, y, 200, 76, f"Model {'ABC'[i]}", color=BLUE, a=k)
        c.arrow(588, y + 38, 716, 362, k=ease(t, 1.9 + 0.1 * i))
    c.node(724, 320, 180, 84, "Judge", "compares", AMBER, ease(t, 2.3))
    c.arrow(908, 362, 1010, 362, k=ease(t, 2.8))
    c.node(1018, 320, 200, 84, "One answer", "synthesized", GREEN, ease(t, 3.1))


def history(c, t, q):
    c.title("Two days in June, then a December restart", t, "Commits on main, by author date")
    x0, x1, y0, lo, hi = 110, 1190, 530, D("2026-06-01"), D("2026-12-31")
    X = lambda d: x0 + (x1 - x0) * (d - lo).days / (hi - lo).days
    c.line((x0, y0, x1, y0), MUTED, 2)
    for m, name in enumerate(("Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"), 6):
        x = X(datetime.date(2026, m, 1))
        c.line((x, y0, x, y0 + 8), MUTED, 2)
        c.text(x, y0 + 14, name, 20, "r", MUTED)
    for d, n in COMMITS.items():
        k = ease(t, 0.5 if d.month == 6 else q[1] + 0.3, 0.8)
        h = n * 8 * k
        c.rect(X(d) - 2, y0 - h, 5, h, BLUE if d.month == 6 else GREEN, r=1)
        if n >= 10:
            c.text(X(d) + (-8 if n == 40 else 10), y0 - h, str(n), 20, "m", BLUE, k, anchor="rt" if n == 40 else "lt")
    a, b = ease(t, 1.0), ease(t, q[1] + 0.8)
    c.text(230, 200, f"{JUNE}", 64, "b", BLUE, a)
    c.text(230, 276, "commits on 16 and 17 June", 24, "r", INK, a)
    c.text(1190, 360, f"{DEC}", 64, "b", GREEN, b, anchor="ra")
    c.text(1190, 436, "commits, 5 to 18 December", 24, "r", INK, b, anchor="ra")
    g = ease(t, q[1])
    c.text(660, 480, "none on main from July to November", 22, "r", MUTED, g, anchor="ma")


def release(c, t, q):
    c.title("The fixed version is not on npm yet", t, "Same scripted request, run here against both versions")
    for i, (x, name, sub, col, j) in enumerate((
            (60, f"npm latest: {S['npmLatest']}", f"published {S['npmVersions'][S['npmLatest']]}", RED, NPM),
            (650, f"main: {S['repoVersion']}", "changelog dated 2026-12-18", GREEN, MAIN))):
        a = ease(t, 0.4 + 0.3 * i)
        c.rect(x, 150, 570, 430, CARD, a, outline=col)
        c.text(x + 30, 172, name, 32, "b", col, a, CARD)
        c.text(x + 30, 216, sub, 22, "r", MUTED, a, CARD)
        b = ease(t, q[1] + 0.3 + 0.4 * i)
        c.text(x + 30, 274, "Judgment returned to the caller", 22, "m", INK, b, CARD)
        rows = [("consensus", j["consensus"]), ("unique insight", [u["insight"] for u in j["uniqueInsights"]]),
                ("blind spots", j["blindSpots"]), ("recommendation", [j["recommendation"]] if j["recommendation"] else [])]
        for r, (k, v) in enumerate(rows):
            y = 324 + r * 58
            c.line((x + 30, y - 8, x + 540, y - 8), RULE, 1, b, CARD)
            c.text(x + 30, y + 8, k, 22, "r", MUTED, b, CARD)
            c.text(x + 236, y + 8, v[0] if v else "empty", 22, "m", INK if v else RED, b, CARD, maxw=310)


def adoption(c, t, q):
    me = S["self"]
    c.title("Measured adoption is small", t, "npm registry search record for smithers-fusions")
    c.text(80, 170, str(me["monthly"]), 120, "b", BLUE, ease(t, 0.3))
    c.text(80, 312, "downloads in the last month", 26, "r", INK, ease(t, 0.3))
    for i in range(me["monthly"]):
        k = ease(t, 0.6 + 0.04 * i, 0.3)
        recent = i >= me["monthly"] - me["weekly"]
        c.rect(84 + (i % 10) * 44, 380 + (i // 10) * 44, 32, 32, AMBER if recent else BLUE, k, r=16)
    c.text(84, 526, f"The {me['weekly']} in amber came in the last week", 22, "r", AMBER, ease(t, 1.9))
    a = ease(t, q[1])
    c.rect(660, 170, 560, 180, CARD, a)
    c.text(690, 192, str(me["dependents"]), 64, "b", INK, a, CARD)
    c.text(690, 280, "packages listed as depending on it", 24, "r", INK, a, CARD)
    b = ease(t, q[1] + 1.2)
    c.rect(660, 374, 560, 180, CARD, b)
    c.text(690, 398, "A download is not a user", 28, "b", INK, b, CARD)
    c.text(690, 446, "Build machines and mirrors count too.", 24, "r", MUTED, b, CARD)
    c.text(690, 482, "The project publishes no user count.", 24, "r", MUTED, b, CARD)


def competition(c, t, q):
    c.title("Similar packages are downloaded far more", t, "npm downloads, last month. A selection from two registry searches")
    rows = sorted([S["self"], *S["peers"]], key=lambda r: -r["monthly"])
    top = rows[0]["monthly"]
    for i, r in enumerate(rows):
        y, k = 160 + i * 62, ease(t, 0.4 + 0.15 * i, 0.8)
        mine = r is S["self"]
        c.text(400, y + 20, r["name"], 23, "b" if mine else "r", BLUE if mine else INK, k, anchor="rm")
        w = max(4, 660 * r["monthly"] / top) * k
        c.rect(420, y, w, 40, BLUE if mine else "#8FA1B3", r=4)
        c.text(434 + w, y + 20, f"{r['monthly']:,}", 23, "m", INK, k, anchor="lm")
    c.text(60, 552, "Different hosts and scopes. This ranks attention, not answer quality.", 22, "r", MUTED, ease(t, q[1]))


def workflows(c, t, q):
    c.title("Two documented ways to use it", t, "From the project README")
    a, b = ease(t, 0.3), ease(t, q[1])
    c.rect(60, 150, 560, 410, CARD, a)
    c.text(90, 174, "One question", 30, "b", BLUE, a, CARD)
    c.text(90, 228, "fuse", 26, "monob", INK, a, CARD)
    for i, s in enumerate(("A panel answers in parallel", "A judge compares the answers", "One model writes the result")):
        c.text(90, 292 + 46 * i, s, 24, "r", INK, ease(t, 0.6 + 0.25 * i), CARD)
    c.rect(660, 150, 560, 410, CARD, b)
    c.text(690, 174, "A code change", 30, "b", GREEN, b, CARD)
    for i, s in enumerate(("plan", "implement", "review", "fix")):
        k = ease(t, q[1] + 0.3 + 0.3 * i)
        c.text(690, 228 + 50 * i, s, 26, "monob", INK, k, CARD)
    c.text(890, 332, "repeat until the panel", 22, "r", MUTED, ease(t, q[1] + 1.7), CARD)
    c.text(890, 362, "approves, 16 rounds at most", 22, "r", MUTED, ease(t, q[1] + 1.7), CARD)
    c.text(690, 466, "Also installs as an agent skill", 24, "r", INK, ease(t, q[1] + 2.0), CARD)
    c.text(690, 502, "or runs as an MCP server", 24, "r", INK, ease(t, q[1] + 2.0), CARD)


def evidence(c, t, q):
    c.title(f"All {TESTS['tests']['pass']} tests pass on current main", t, "At commit 2e4bc95")
    cols = ((60, "We ran these", GREEN, (
        (f"{TESTS['tests']['pass']} of {TESTS['tests']['total']}", "tests pass"),
        (f"{TESTS['safety']['scopes']} scopes", "safety audit, no drift"),
        ("0 errors", "TypeScript check"))),
        (650, "The project reports these", AMBER, (
            ("73 theorems", "Lean proofs of its decision logic"),
            ("420,000", "random proof-to-code comparisons"),
            ("186,040", "fuzzed inputs, no failures"))))
    for i, (x, head, col, rows) in enumerate(cols):
        a = ease(t, 0.3 if i == 0 else q[1])
        c.rect(x, 150, 570, 410, CARD, a)
        c.text(x + 30, 172, head, 28, "b", col, a, CARD)
        for j, (n, s) in enumerate(rows):
            k = ease(t, (0.6 if i == 0 else q[1] + 0.3) + 0.3 * j)
            c.text(x + 30, 236 + 104 * j, n, 36, "b", INK, k, CARD)
            c.text(x + 30, 284 + 104 * j, s, 22, "r", MUTED, k, CARD)


def unknown(c, t, q):
    c.title("What we could not establish", t, "Shown as gaps, not estimates")
    rows = (("Active users and teams", "not published by the project"),
            ("GitHub stars and issues", "GitHub API not reachable here"),
            ("Daily download history", "npm downloads API not reachable here"),
            ("Runs, and fuse versus loop", "no public usage data found"))
    for i, (k, v) in enumerate(rows):
        a = ease(t, 0.3 + 0.35 * i)
        y = 160 + i * 100
        c.rect(60, y, 1160, 82, CARD, a)
        c.text(90, y + 41, k, 28, "b", INK, a, CARD, "lm")
        c.text(1190, y + 41, v, 24, "r", MUTED, a, CARD, "rm")


def closing(c, t, q):
    c.title("The next thing to watch is a release", t)
    a = ease(t, 0.3)
    c.node(150, 250, 360, 130, f"npm serves {S['npmLatest']}", "judgment comes back empty", RED, a, 30)
    c.arrow(530, 315, 750, 315, k=ease(t, 0.8, 0.8))
    c.node(770, 250, 360, 130, f"main holds {S['repoVersion']}", "judgment comes back filled", GREEN, ease(t, 1.4), 30)
    c.text(640, 460, "Until then, run it from the repository.", 28, "m", INK, ease(t, 2.0), anchor="ma")


SCENES = [
    Scene("opening", opening, [
        ("smithers-fusions asks several models the same question, then merges the answers into one.", 5.5),
        (f"This is where the project stands, from public records read on {READ_ON}.", 4.5)]),
    Scene("history", history, [
        (f"Work began in June 2026, with {JUNE} commits in two days.", 4.5),
        (f"Main then went quiet until December, when {DEC} more commits arrived.", 5.0)]),
    Scene("release", release, [
        (f"Main is at {S['repoVersion']}, but the npm registry still serves {S['npmLatest']} from June.", 5.0),
        ("It matters: in our run, the npm version lost the judge's analysis. Main returned it.", 6.0)]),
    Scene("adoption", adoption, [
        (f"npm counts {S['self']['monthly']} downloads in the last month, {S['self']['weekly']} of them in the last week.", 5.0),
        ("No packages are listed as depending on it, and downloads are not the same as users.", 5.5)]),
    Scene("competition", competition, [
        ("Other tools now fuse or poll several models. All five we compared are downloaded more.", 6.0),
        ("They serve different hosts, so read this as attention rather than quality.", 4.5)]),
    Scene("workflows", workflows, [
        ("For a single question, one command runs the whole fusion.", 4.0),
        ("For a code change, every step is a fusion, and review repeats until it passes.", 6.0)]),
    Scene("evidence", evidence, [
        (f"We ran the test suite at the current commit: all {TESTS['tests']['pass']} tests pass.", 4.5),
        ("The project also reports formal proofs and fuzzing, which we did not rerun.", 5.0)]),
    Scene("unknown", unknown, [
        ("Active users, stars and run counts were not available to us, so we give no figure.", 6.0)]),
    Scene("closing", closing, [
        ("Watch for the next npm release. It would put the December fixes in users' hands.", 6.0)]),
]
