"""Video 3: one runFusion() request traced through the source.

Timings come from data/trace.json (example/trace_fuse.ts). Code excerpts are
listed in EXCERPTS and check.py verifies each line against src/.
"""
import json
from pathlib import Path

from vlib import (AMBER, BLUE, CARD, CODE_DIM, CODE_FG, GREEN, INK, LAMBER, LBLUE, LGREEN, LRED, MUTED, RED, RULE,
                  Scene, ease)

DATA = Path(__file__).resolve().parent / "data"
TR = json.loads((DATA / "trace.json").read_text())
SPANS = TR["spans"]
OF = lambda name: [s for s in SPANS if s["agent"] == name]
JUDGE, WRITER = OF("referee")[0], OF("writer")[0]
WAIT = JUDGE["start"] - max(s["end"] for n in ("clean", "nested") for s in OF(n))

EXCERPTS = {
    "src/fusion.ts": {
        "task": ["id: `panelist-${member.id}`,", "output: outputs.panelResponse,",
                 "agent: schemaFailFastAgent(member.agent),", "retries,", "timeoutMs,", "continueOnFail: true,",
                 "children: panelistPrompt(input.prompt, member.id),"],
        "load": ["const outs = await loadRunOutputs(kit, runId);",
                 "panelRows = sortPanelRowsByInputOrder(outs.panelResponse ?? [], input.panel);",
                 "judgmentRow = outs.judgment?.at(-1);", "outputRow = outs.synthesis?.at(-1);"],
        "missing": ["if (outputRow === undefined) {", "throw new FusionError("],
    },
    "src/coerce.ts": {
        "unwrap": ["if (matches.length === 1) {", "const { key, inner } = matches[0]!;",
                   "if (siblingsEmpty) return { ok: true, data: schema.parse(inner) };"],
    },
}
FUSION, COERCE = EXCERPTS["src/fusion.ts"], EXCERPTS["src/coerce.ts"]
PATH = (("runFusion", "resolve specs"), ("fuseWith", "build the workflow"), ("runWorkflow", "smithers runtime"),
        ("loadOutputs", "read SQLite"), ("coerceToSchema", "validate"))


def request(c, t, q):
    c.title("One fusion request, three uneven panelists", t, "Scripted agents on the real runtime, at commit 2e4bc95")
    c.code(60, 150, 1160, [
        [("runFusion", LBLUE), ("({", CODE_FG)],
        [("  prompt: ", CODE_DIM), ('"How do I add idempotency keys safely?"', LGREEN), (",", CODE_FG)],
        [("  panel: ", CODE_DIM), ("[clean, nested, down]", CODE_FG), (",", CODE_FG)],
        [("  judge: ", CODE_DIM), ("referee", LAMBER), (", synthesizer: ", CODE_DIM), ("writer", LAMBER)],
        "})"], ease(t, 0.3), 22, 34)
    for i, (n, s, col) in enumerate((("clean", "answers normally", GREEN), ("nested", "hides JSON inside JSON", AMBER),
                                     ("down", "fails every time", RED))):
        c.node(60 + i * 400, 420, 360, 120, n, s, col, ease(t, q[1] + 0.35 * i), 30)


def path(c, t, q):
    c.title("The path through the source", t, "src/fusion.ts, src/coerce.ts and the smithers-orchestrator package")
    for i, (n, s) in enumerate(PATH):
        x = 60 + i * 238
        k = ease(t, 0.3 + 0.35 * i)
        c.node(x, 160, 208, 100, n, s, BLUE, k, 22)
        if i:
            c.arrow(x - 28, 210, x - 2, 210, k=k)
    a = ease(t, q[1])
    c.line((640, 262, 640, 316), RULE, 3, a)
    c.rect(60, 316, 1160, 260, CARD, a, outline=RULE)
    c.text(90, 334, "Inside runWorkflow", 24, "b", INK, a, CARD)
    for i, n in enumerate(("panelist-clean", "panelist-nested", "panelist-down")):
        k = ease(t, q[1] + 0.4)
        c.node(90, 376 + i * 64, 280, 52, n, None, BLUE, k, 22)
        c.arrow(376, 402 + i * 64, 518, 466, k=ease(t, q[1] + 0.9))
    c.node(526, 420, 240, 92, "judge", "reads the answers", AMBER, ease(t, q[1] + 1.3), 24)
    c.arrow(772, 466, 896, 466, k=ease(t, q[1] + 1.7))
    c.node(904, 420, 280, 92, "synthesize", "reads both", GREEN, ease(t, q[1] + 2.0), 24)


def task(c, t, q):
    c.title("Each panelist is a bounded, optional task", t, "Excerpt from fuseWith in src/fusion.ts")
    hot = t > q[1]
    keys = ("retries,", "timeoutMs,", "continueOnFail: true,")
    lines = [(ln, LAMBER if hot and ln in keys else CODE_FG) for ln in FUSION["task"]]
    c.code(60, 150, 740, lines, ease(t, 0.3), 21, 42, 24, header="props of one panelist Task")
    for i, (n, s) in enumerate((("3 attempts", "retries defaults to 2"), ("10 minutes", "timeout per task"),
                                ("Optional", "a failure does not stop the run"))):
        a = ease(t, q[1] + 0.3 + 0.35 * i)
        c.rect(840, 150 + i * 138, 380, 118, CARD, a)
        c.text(866, 168 + i * 138, n, 32, "b", AMBER, a, CARD)
        c.text(866, 218 + i * 138, s, 22, "r", INK, a, CARD, maxw=340)


def gantt(c, t, q):
    c.title("A dead panelist delays everyone", t, "Recorded trace. Agent work is a scripted sleep of 60 to 200 ms")
    x0, x1, y0 = 200, 1200, 176
    X = lambda ms: x0 + (x1 - x0) * ms / 4200
    for s in range(0, 5):
        c.line((X(s * 1000), 160, X(s * 1000), 500), RULE, 1)
        c.text(X(s * 1000), 510, f"{s} s", 20, "r", MUTED, anchor="ma")
    clock = 4200 * min(1, max(0, (t - 0.5) / (q[2] - 0.5)))
    for i, (n, col) in enumerate((("clean", GREEN), ("nested", AMBER), ("down", RED), ("referee", BLUE), ("writer", BLUE))):
        y = y0 + i * 64
        c.text(180, y + 20, n, 24, "m", INK, anchor="rm")
        for s in OF(n):
            if clock > s["start"]:
                c.rect(X(s["start"]), y, max(4, X(min(s["end"], clock)) - X(s["start"])), 40, col, r=4)
    a = ease(t, q[1])
    for k, s in enumerate(OF("down")):
        if clock > s["end"]:
            c.text(X(s["end"]) + 8, y0 + 148, f"try {k + 1}", 20, "m", RED, a, anchor="lm")
    w = ease(t, q[2])
    xa, xb = X(max(OF("clean")[0]["end"], OF("nested")[0]["end"])), X(JUDGE["start"])
    c.line((xa, y0 + 212, xb - 4, y0 + 212), INK, 3, w)
    for x in (xa, xb - 4):
        c.line((x, y0 + 202, x, y0 + 222), INK, 3, w)
    c.text((xa + xb) / 2, y0 + 246, f"{WAIT / 1000:.1f} s waiting on retries", 26, "b", INK, w, anchor="mm")


def nested(c, t, q):
    c.title("A mangled answer is recovered, not guessed", t, "schemaFailFastAgent calls safeCoerce in src/coerce.ts")
    c.code(60, 150, 1160, [[('{ model: "", answer: ', CODE_FG), ('"{\\"model\\":\\"nested\\",\\"answer\\":\\"Store...\\"}"', LRED),
                            (" }", CODE_FG)]], ease(t, 0.3), 21, 30, 18, header="what the panelist sent (shortened)")
    c.code(60, 264, 1160, [(ln, LAMBER if "siblingsEmpty" in ln and t > q[1] else CODE_FG)
                           for ln in COERCE["unwrap"]], ease(t, 1.2), 21, 32, 18, header="src/coerce.ts, excerpt with lines omitted")
    b = ease(t, q[1] + 0.4)
    c.code(60, 446, 1160, [[('{ model: "nested", answer: ', CODE_FG), ('"Store the key with the response"', LGREEN), (" }", CODE_FG)]],
           b, 21, 30, 18, header="what the judge sees (confidence omitted)")
    c.text(60, 562, "Unwraps only when one field fits the schema and the other fields are empty.", 24, "m", INK, ease(t, q[1] + 1.0))


def judge(c, t, q):
    c.title("The judge works with who showed up", t, "Prompt size at each stage of this trace, in characters")
    rows = (("panelist", OF("nested")[0]["promptChars"], "the question", BLUE),
            ("judge", JUDGE["promptChars"], "plus 2 answers and an output shape", AMBER),
            ("synthesizer", WRITER["promptChars"], "plus the judgment", GREEN))
    for i, (n, v, s, col) in enumerate(rows):
        y, k = 160 + 100 * i, ease(t, 0.3 + 0.5 * i, 0.8)
        c.text(220, y + 28, n, 26, "m", INK, k, anchor="rm")
        c.rect(240, y, 760 * v / WRITER["promptChars"] * k, 56, col, r=4)
        c.text(256 + 760 * v / WRITER["promptChars"] * k, y + 28, str(v), 26, "b", INK, k, anchor="lm")
        c.text(240, y + 62, s, 20, "r", MUTED, k)
    a = ease(t, q[1])
    c.rect(60, 476, 1160, 104, CARD, a)
    c.text(90, 498, "Answers the judge saw", 24, "b", INK, a, CARD)
    c.text(90, 536, "clean and nested", 24, "m", GREEN, a, CARD)
    c.text(660, 498, "Missing", 24, "b", INK, a, CARD)
    c.text(660, 536, "down, after 3 failed attempts", 24, "m", RED, a, CARD)


def load(c, t, q):
    c.title("Reading results back once lost the judgment", t, "Excerpt from fuseWith in src/fusion.ts")
    c.code(60, 146, 1160, [(ln, LAMBER if i == 0 else CODE_FG) for i, ln in enumerate(FUSION["load"])], ease(t, 0.3), 20, 34, 18)
    for i, (x, h, col, a, sub) in enumerate((
            (60, "0.1.0: raw SQL row", RED, "unique_insights, blind_spots", "no match for the schema, so an empty judgment"),
            (650, "main: loadOutputs", GREEN, "uniqueInsights, blindSpots", "matches the schema, so the real judgment"))):
        k = ease(t, q[1] + 0.8 * i)
        c.rect(x, 346, 570, 200, CARD, k, outline=col)
        c.text(x + 28, 368, h, 28, "b", col, k, CARD)
        c.text(x + 28, 424, a, 22, "mono", INK, k, CARD)
        c.text(x + 28, 480, sub, 22, "r", INK, k, CARD, maxw=520)


def result(c, t, q):
    c.title("What can fail, and what cannot", t, "Read from the source of fuseWith")
    rows = (("One panelist fails", "dropped, the fusion continues", GREEN),
            ("The judge fails", "synthesis continues with an empty judgment", AMBER),
            ("No valid final answer", "the caller gets a FusionError", RED))
    for i, (k, v, col) in enumerate(rows):
        a = ease(t, 0.3 + 0.5 * i)
        y = 150 + i * 86
        c.rect(60, y, 1160, 70, CARD, a)
        c.rect(60, y, 10, 70, col, a, r=4)
        c.text(96, y + 35, k, 27, "b", INK, a, CARD, "lm")
        c.text(1190, y + 35, v, 25, "r", INK, a, CARD, "rm")
    b = ease(t, q[1])
    c.rect(60, 430, 1160, 150, CARD, b, outline=GREEN)
    c.text(90, 450, f"This request: {TR['result']['status']} in {TR['totalMs'] / 1000:.1f} s", 26, "b", GREEN, b, CARD)
    c.text(90, 494, TR["result"]["answer"], 26, "m", INK, b, CARD)
    c.text(90, 536, f"{len(TR['result']['panel'])} of 3 panelists, judgment confidence {TR['result']['judgment']['confidence']}", 23, "r", MUTED, b, CARD)


SCENES = [
    Scene("request", request, [
        ("Follow one request through smithers-fusions, from call to answer.", 4.5),
        ("One panelist behaves, one mangles its output, and one is down.", 5.5)]),
    Scene("path", path, [
        ("runFusion resolves the panel, fuseWith builds a workflow, and smithers runs it.", 6.0),
        ("Inside, panelists run in parallel. Then the judge runs, then the synthesizer.", 6.0)]),
    Scene("task", task, [
        ("Every panelist becomes a task with its own prompt and output schema.", 4.5),
        ("Three settings contain a bad panelist: retries, a timeout, and continueOnFail.", 6.0)]),
    Scene("gantt", gantt, [
        ("Here is the recorded trace. Two panelists finish within about half a second.", 4.5),
        ("The third is retried twice, with growing pauses.", 4.0),
        (f"The judge waits for it, so one dead model cost this request {WAIT / 1000:.1f} seconds.", 5.5)]),
    Scene("nested", nested, [
        ("The second panelist returned its whole answer as a string inside one field.", 5.0),
        ("The coercer unwraps it only when nothing else would be lost.", 5.5)]),
    Scene("judge", judge, [
        ("Prompts grow as evidence accumulates: question, answers, then judgment.", 5.0),
        ("The judge received two answers. The failed panelist is simply absent.", 5.0)]),
    Scene("load", load, [
        ("Results are read back from a temporary SQLite database.", 4.0),
        ("Version 0.1.0 read raw column names, so every judgment came back empty.", 6.0)]),
    Scene("result", result, [
        ("Panelists and the judge may fail. Only a missing or invalid final answer is fatal.", 5.5),
        ("This request finished, with two of its three panelists.", 5.0)]),
]
