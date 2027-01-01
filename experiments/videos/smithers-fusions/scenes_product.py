"""Video 2: tutorial. Outputs come from data/loop.json, recorded by example/run_loop.py."""
import json
from pathlib import Path

from vlib import (AMBER, BLUE, CARD, CODE_DIM, GREEN, INK, LAMBER, LBLUE, LGREEN, LRED, MUTED, RED, RULE, Scene,
                  ease)

HERE = Path(__file__).resolve().parent
LOOP = json.loads((HERE / "data" / "loop.json").read_text())["steps"]
CLI = [s for s in LOOP if s["kind"] == "cli"]
ACCEPT = [s for s in LOOP if s["kind"] == "accept"]
PLAN, IMPL, REV1, FIX, REV2, STATUS = (s["output"] for s in CLI)
ISSUE = REV1["verdict"]["issues"][0]["description"]
V1 = (HERE / "example" / "limiter_v1.ts").read_text().splitlines()
V2 = (HERE / "example" / "limiter_v2.ts").read_text().splitlines()
STEPS = ("plan", "implement", "review", "fix", "review")


def rail(c, now, t):
    """Where we are in the loop. `now` is a step index; len(STEPS) means finished."""
    for i, s in enumerate(STEPS):
        x = 60 + i * 236
        done, here = i < now, i == now
        c.rect(x, 26, 216, 40, BLUE if here else CARD, r=8, outline=BLUE if here else (GREEN if done else RULE))
        c.text(x + 108, 46, s, 21, "b" if here else "m", "#FFFFFF" if here else (GREEN if done else MUTED),
               on=BLUE if here else CARD, anchor="mm")
        if i < len(STEPS) - 1:
            c.line((x + 218, 46, x + 234, 46), MUTED, 2)


def head(c, s, t):
    c.text(60, 92, s, 34, "b", a=ease(t, 0, 0.4), maxw=1160)


def command(c, y, parts, t, start=0.3):
    """A shell command. Session flags after the first command are the same id."""
    c.code(60, y, 1160, [[("$ ", CODE_DIM), *parts]], ease(t, start), 21, 30, 18)


def checks(c, x, y, w, lines, t, start):
    a = ease(t, start)
    c.rect(x, y, w, 66 + 44 * len(lines), CARD, a)
    c.text(x + 24, y + 16, "Your own acceptance checks", 22, "b", INK, a, CARD)
    for i, ln in enumerate(lines):
        mark, name, want, got = ln.split()
        ok = mark == "ok"
        k = ease(t, start + 0.3 + 0.25 * i)
        yy = y + 58 + 44 * i
        c.text(x + 24, yy, "pass" if ok else "FAIL", 22, "b", GREEN if ok else RED, k, CARD)
        c.text(x + 104, yy, name, 22, "m", INK, k, CARD)
        c.text(x + 194, yy, f"want {want.split('=')[1]}, got {got.split('=')[1]}", 22, "r", INK if ok else RED, k, CARD)


def intro(c, t, q):
    c.title("Add a rate limiter, and let a panel review it", t, "A full pass through the smithers-fusions coding loop")
    a = ease(t, 0.4)
    c.rect(60, 170, 540, 350, CARD, a)
    c.text(90, 194, "The task", 26, "b", BLUE, a, CARD)
    for i, s in enumerate(("Allow a burst of 5 requests", "Refill 1 request per second", "Never save up more than 5")):
        c.text(90, 246 + i * 56, s, 27, "m", INK, ease(t, 0.7 + 0.4 * i), CARD)
    b = ease(t, q[1])
    c.rect(640, 170, 580, 350, CARD, b)
    c.text(670, 194, "The panel in this demo", 26, "b", AMBER, b, CARD)
    for i, (n, s) in enumerate((("burst", "sends 100 requests at once"), ("refill", "waits 2 seconds, sends 100"),
                                ("idle", "waits a minute, sends 100"))):
        k = ease(t, q[1] + 0.3 + 0.3 * i)
        c.text(670, 246 + i * 56, n, 24, "monob", INK, k, CARD)
        c.text(780, 246 + i * 56, s, 24, "r", INK, k, CARD)
    k = ease(t, q[1] + 1.4)
    c.text(670, 430, "Small programs on this machine, not AI models.", 23, "m", MUTED, k, CARD)
    c.text(670, 468, "The CLI is unmodified, run from the repository.", 23, "m", MUTED, k, CARD)


def plan(c, t, q):
    rail(c, 0, t)
    head(c, "Start with a plan", t)
    c.code(60, 150, 1160, [
        [("$ ", CODE_DIM), ("export OPENAI_BASE_URL=", "#E8EEF4"), ("http://127.0.0.1:PORT/v1", LGREEN),
         ("   # where compat: ids are served", CODE_DIM)],
        [("$ ", CODE_DIM), ("smithers-fusions plan ", LBLUE), ('"add rate limiting" ', LGREEN), ("\\", CODE_DIM)],
        [("    --panel ", LAMBER), ("compat:burst,compat:refill,compat:idle ", "#E8EEF4"), ("\\", CODE_DIM)],
        [("    --judge ", LAMBER), ("compat:referee ", "#E8EEF4"), ("--session ", LAMBER), ("sf-demo --json", "#E8EEF4")],
    ], ease(t, 0.3), 21, 32)
    a = ease(t, q[1])
    c.rect(60, 330, 1160, 262, CARD, a)
    c.text(90, 346, "Returned plan", 24, "b", BLUE, a, CARD)
    for i, s in enumerate(PLAN["plan"]["steps"]):
        k = ease(t, q[1] + 0.3 + 0.3 * i)
        c.text(90, 388 + 40 * i, f"{i + 1}. {s['title']}: {s['detail']}", 24, "r", INK, k, CARD)
    k = ease(t, q[1] + 1.0)
    c.text(90, 482, "Risk", 24, "b", RED, k, CARD)
    c.text(160, 482, PLAN["plan"]["risks"][0], 24, "r", INK, k, CARD)
    k = ease(t, q[1] + 1.4)
    c.text(90, 538, "Next", 24, "b", MUTED, k, CARD)
    c.text(160, 540, PLAN["cta"]["commands"][0]["command"], 21, "mono", INK, k, CARD)


def implement(c, t, q):
    rail(c, 1, t)
    head(c, "You apply the edit, not the tool", t)
    command(c, 150, [("smithers-fusions implement ", LBLUE), ("--session sf-demo --json", LAMBER)], t)
    bad = next(i for i, ln in enumerate(V1) if "tokens = tokens" in ln)
    lines = [(ln, LRED if i == bad and t > q[1] else "#E8EEF4") for i, ln in enumerate(V1) if i]
    c.code(60, 238, 1160, lines, ease(t, 1.0), 20, 28, 16, header="limiter.ts, first draft")
    g = ease(t, 0.7)
    c.text(860, 330, "Guidance returned", 22, "b", LBLUE, g, INK)
    c.text(860, 368, IMPL["implementation"]["summary"], 22, "r", "#E8EEF4", g, INK)
    c.text(860, 402, IMPL["implementation"]["changes"][0]["description"], 22, "r", "#E8EEF4", g, INK)


def review(c, t, q):
    rail(c, 2, t)
    head(c, "The review finds a real bug", t)
    command(c, 150, [("smithers-fusions review ", LBLUE), ("--session sf-demo --json", LAMBER)], t)
    a = ease(t, 0.8)
    c.rect(60, 240, 500, 200, CARD, a, outline=RED)
    c.text(86, 262, "lgtm: false", 30, "monob", RED, a, CARD)
    c.text(86, 318, REV1["verdict"]["summary"], 24, "m", INK, a, CARD)
    c.text(86, 356, ISSUE, 23, "r", INK, a, CARD, maxw=450)
    c.text(86, 394, "in limiter.ts, severity high", 22, "r", MUTED, a, CARD)
    b = ease(t, q[1])
    if b > 0.01:
        c.text(620, 240, "Tokens saved while a client is idle", 24, "b", INK, b)
        x0, y0, x1, y1 = 680, 560, 1130, 290
        Y = lambda v: y0 - (y0 - y1) * v / 70
        for v in (0, 20, 40, 60):
            c.line((x0, Y(v), x1, Y(v)), RULE, 1, b)
            c.text(x0 - 12, Y(v), str(v), 20, "r", MUTED, b, anchor="rm")
        for s in (0, 20, 40, 60):
            c.text(x0 + (x1 - x0) * s / 60, y0 + 10, f"{s}s", 20, "r", MUTED, b, anchor="ma")
        k = ease(t, q[1] + 0.4, 2.0)
        c.line((x0, Y(5), x0 + (x1 - x0) * k, Y(5)), GREEN, 4)
        c.line((x0, Y(5), x0 + (x1 - x0) * k, Y(5 + 60 * k)), RED, 4)
        e = ease(t, q[1] + 2.2)
        c.text(x1 + 12, Y(65), "65", 28, "b", RED, e, anchor="lm")
        c.text(x1 + 12, Y(5), "5", 28, "b", GREEN, e, anchor="lm")
        c.text(x0 + 60, Y(52), "first draft", 22, "m", RED, e)
        c.text(x0 + 290, Y(5) - 32, "intended limit", 22, "m", GREEN, e)


def fix(c, t, q):
    rail(c, 3, t)
    head(c, "Apply the fix: cap the refill", t)
    command(c, 150, [("smithers-fusions fix ", LBLUE), ("--session sf-demo --json", LAMBER)], t)
    a = ease(t, 0.8)
    old = next(ln.strip() for ln in V1 if "tokens = tokens" in ln)
    new = next(ln.strip() for ln in V2 if "Math.min" in ln)
    c.code(60, 240, 1160, [("- " + old, LRED), ("+ " + new, LGREEN)], a, 21, 36, 18, header="limiter.ts")
    checks(c, 60, 400, 560, ACCEPT[1]["lines"], t, q[1])
    b = ease(t, q[1] + 1.2)
    c.text(660, 436, "Before the fix, the idle check", 25, "r", INK, b)
    c.text(660, 472, "admitted 65 requests.", 25, "r", INK, b)
    c.text(660, 516, "Now it admits 5.", 25, "b", GREEN, b)


def again(c, t, q):
    rail(c, 4, t)
    head(c, "Review again until the verdict changes", t)
    command(c, 150, [("smithers-fusions review ", LBLUE), ("--session sf-demo --json", LAMBER)], t)
    a = ease(t, 0.8)
    c.rect(60, 250, 560, 310, CARD, a, outline=GREEN)
    c.text(90, 276, "lgtm: true", 34, "monob", GREEN, a, CARD)
    c.text(90, 340, REV2["verdict"]["summary"], 26, "m", INK, a, CARD)
    c.text(90, 386, f"phase: {REV2['phase']}", 26, "m", INK, a, CARD)
    c.text(90, 432, "issues: none", 26, "m", INK, a, CARD)
    b = ease(t, q[1])
    c.rect(660, 250, 560, 310, CARD, b)
    c.text(690, 276, "The verdict was not scripted", 26, "b", INK, b, CARD)
    for i, s in enumerate(("Each checker ran limiter.ts again.", "The judge read their answers.",
                           "The verdict followed from them.")):
        c.text(690, 334 + 48 * i, s, 25, "r", INK, ease(t, q[1] + 0.3 + 0.35 * i), CARD)


def worked(c, t, q):
    rail(c, 5, t)
    head(c, "Two signs that it worked", t)
    command(c, 150, [("smithers-fusions status ", LBLUE), ("--session sf-demo --json", LAMBER)], t)
    a = ease(t, 0.7)
    c.rect(60, 250, 560, 250, CARD, a, outline=GREEN)
    for i, k in enumerate(("status", "phase", "lgtm", "iteration")):
        v = STATUS[k]
        c.text(90, 276 + 52 * i, k, 25, "r", MUTED, a, CARD)
        c.text(260, 276 + 52 * i, str(v).lower(), 25, "monob", INK, a, CARD)
    checks(c, 660, 250, 560, ACCEPT[1]["lines"], t, q[1])
    c.text(660, 470, "Keep your own checks: a panel can be wrong.", 24, "m", INK, ease(t, q[1] + 1.2), maxw=560)


def yours(c, t, q):
    c.title("Moving to real models", t, "Documented in the README. Not run for this video")
    c.code(60, 150, 1160, [
        [("$ ", CODE_DIM), ("smithers-fusions plan ", LBLUE), ('"add rate limiting" ', LGREEN), ("\\", CODE_DIM)],
        [("    --panel ", LAMBER), ("claude-code,codex ", "#E8EEF4"), ("--judge ", LAMBER), ("claude-code", "#E8EEF4")],
    ], ease(t, 0.3), 22, 34)
    c.text(60, 278, "Sign in to each coding agent first. Their answers will vary from run to run.", 24, "r", INK, ease(t, 0.8))
    b = ease(t, q[1])
    c.rect(60, 340, 1160, 230, CARD, b, outline=AMBER)
    c.text(90, 362, "Seen while recording, at commit 2e4bc95", 25, "b", AMBER, b, CARD)
    c.text(90, 414, "plan, implement, review and fix printed their result but did not exit.", 24, "r", INK, b, CARD)
    c.text(90, 450, "Our script stopped each one after 5 seconds, and the run continued.", 24, "r", INK, b, CARD)
    c.text(90, 506, "implement, review and fix also print a log entry before the JSON.", 24, "r", INK, ease(t, q[1] + 0.8), CARD)


SCENES = [
    Scene("intro", intro, [
        ("Here is a small task: a rate limiter that allows five requests at once.", 5.0),
        ("To keep the demo repeatable, the panel is three scripted checkers instead of AI models.", 6.0)]),
    Scene("plan", plan, [
        ("Name the task, the panel, the judge and a session.", 4.5),
        ("The plan comes back with its steps, a risk, and the next command to run.", 5.5)]),
    Scene("implement", implement, [
        ("The implement step returns guidance. You make the edit yourself.", 4.5),
        ("This first draft has a mistake on the red line. Leave it in and see what happens.", 6.0)]),
    Scene("review", review, [
        ("The review comes back with lgtm false. The idle check failed.", 4.5),
        ("After a quiet minute, the draft lets 65 requests through instead of 5.", 6.5)]),
    Scene("fix", fix, [
        ("The fix step says to cap the balance, which is one line of code.", 4.5),
        ("Run your own checks after the edit. All three now pass.", 5.5)]),
    Scene("again", again, [
        ("Run the review again. This time lgtm is true and the phase is done.", 5.0),
        ("The verdict changed because the code changed.", 5.0)]),
    Scene("worked", worked, [
        ("First sign: status reports finished, done, and lgtm true.", 4.5),
        ("Second sign: checks you wrote yourself pass too.", 5.0)]),
    Scene("yours", yours, [
        ("With real models, only the panel and judge names change. We did not run that here.", 5.5),
        ("Two rough edges to expect if you script it today.", 6.0)]),
]
