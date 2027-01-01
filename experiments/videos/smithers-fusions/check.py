#!/usr/bin/env python3
"""Checks for the bundle, and for rendered movies when --movies is given.

  python3 check.py                 layout, captions, data and source excerpts
  python3 check.py --movies DIR    the above, plus every MP4 in full
"""
import argparse
import io
import json
import subprocess
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

from render import HERE, VIDEOS, scenes
from vlib import BODY_BOTTOM, FPS, H, W, cue_list, duration, frame, vtt

REPO = HERE.parents[2]
count = 0


def ok(cond: bool, what: str) -> None:
    global count
    count += 1
    if not cond:
        raise SystemExit(f"FAIL {what}")


def overlap(a, b) -> bool:
    return min(a[2], b[2]) - max(a[0], b[0]) > 2 and min(a[3], b[3]) - max(a[1], b[1]) > 2


def check_layout(name: str) -> None:
    sc = scenes(name)
    total = duration(sc)
    ok(45 <= total <= 90, f"{name}: duration {total}")
    for i in range(int(total * 4)):
        t = i / 4
        c = frame(sc, t)  # raises when text exceeds its container or a caption needs 3 lines
        for box, s in c.boxes:
            ok(20 <= box[0] and box[2] <= W - 20 and box[1] >= 0 and box[3] <= H, f"{name} {t}s: off frame {s!r}")
            ok(box[1] > 622 or box[3] <= BODY_BOTTOM, f"{name} {t}s: under the captions {s!r}")
        for j, (a, sa) in enumerate(c.boxes):
            for b, sb in c.boxes[j + 1:]:
                ok(not overlap(a, b), f"{name} {t}s: {sa!r} overlaps {sb!r}")


def check_captions(name: str) -> None:
    sc = scenes(name)
    cues = cue_list(sc)
    ok(cues[0][0] == 0 and abs(cues[-1][1] - duration(sc)) < 1e-6, f"{name}: captions span the video")
    for (a, b, s), nxt in zip(cues, [*cues[1:], None]):
        ok(nxt is None or abs(nxt[0] - b) < 1e-6, f"{name}: gap after {s!r}")
        ok(len(s) / (b - a) <= 19, f"{name}: {len(s) / (b - a):.1f} characters per second: {s!r}")
    ok((HERE / "captions" / f"{name}.vtt").read_text() == vtt(sc), f"{name}: sidecar is current")


def check_data() -> None:
    import scenes_engineering as eng
    for path, groups in eng.EXCERPTS.items():
        src = [ln.strip() for ln in (REPO / path).read_text().splitlines()]
        for key, lines in groups.items():
            at = -1
            for ln in lines:
                ok(ln in src[at + 1:], f"{path} [{key}] no longer contains, in order: {ln}")
                at = src.index(ln, at + 1)
    load = lambda n: json.loads((HERE / "data" / n).read_text())
    tr, old = load("trace.json"), load("trace-npm-0.1.0.json")
    attempts = {n: sum(s["agent"] == n for s in tr["spans"]) for n in ("clean", "nested", "down", "referee", "writer")}
    ok(attempts == {"clean": 1, "nested": 1, "down": 3, "referee": 1, "writer": 1}, f"trace attempts {attempts}")
    ref = next(s for s in tr["spans"] if s["agent"] == "referee")
    ok(ref["answersSeen"] == ["clean", "nested"], "the judge saw two answers")
    ok(tr["result"]["judgment"]["consensus"] == ["Persist the key"], "main returns the judgment")
    ok(old["result"]["judgment"]["consensus"] == [] and old["result"]["judgment"]["recommendation"] == "",
       "npm 0.1.0 returns the empty judgment")
    loop = load("loop.json")["steps"]
    ok([s["args"][0] if s["kind"] == "cli" else "accept" for s in loop] ==
       ["plan", "implement", "accept", "review", "fix", "accept", "review", "status"], "loop order")
    ok([s["output"]["lgtm"] for s in loop if s["kind"] == "cli" and s["args"][0] == "review"] == [False, True], "verdicts")
    ok([s["exitedOnItsOwn"] for s in loop if s["kind"] == "cli"] == [False] * 5 + [True], "process lifetime as shown")
    ok([s["logBeforeJson"] for s in loop if s["kind"] == "cli"] == [False, True, True, True, True, False], "log lines as shown")
    st = load("state.json")
    ok(all(p["monthly"] > st["self"]["monthly"] for p in st["peers"]), "every peer is downloaded more")


def probe(p: Path) -> dict:
    return json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(p)],
                                     check=True, capture_output=True, text=True).stdout)


def check_movie(name: str, folder: Path) -> None:
    p = folder / f"smithers-fusions-{name}.mp4"
    sc, info = scenes(name), probe(p)
    kinds = [s["codec_type"] for s in info["streams"]]
    v = info["streams"][kinds.index("video")]
    ok("audio" not in kinds and kinds.count("video") == 1 and kinds.count("subtitle") == 1, f"{name}: streams {kinds}")
    ok((v["width"], v["height"], v["r_frame_rate"], v["pix_fmt"]) == (W, H, f"{FPS}/1", "yuv420p"), f"{name}: format")
    ok(int(v["nb_frames"]) == round(duration(sc) * FPS), f"{name}: frame count {v['nb_frames']}")
    ok(abs(float(v["duration"]) - duration(sc)) < 0.05, f"{name}: duration {v['duration']}")
    dec = subprocess.run(["ffmpeg", "-v", "error", "-threads", "1", "-i", str(p), "-map", "0:v", "-f", "null", "-"],
                         capture_output=True, text=True)
    ok(dec.returncode == 0 and not dec.stderr.strip(), f"{name}: full decode {dec.stderr[:200]}")
    srt = subprocess.run(["ffmpeg", "-v", "error", "-i", str(p), "-map", "0:s:0", "-f", "srt", "-"],
                         check=True, capture_output=True, text=True).stdout
    cues = cue_list(sc)
    ok(srt.count("-->") == len(cues) and all(s in srt for _, _, s in cues), f"{name}: embedded track has every cue")
    for a, b, s in cues:  # the picture under each cue is the frame we meant to draw
        t = int((a + b) / 2 * FPS) / FPS
        png = subprocess.run(["ffmpeg", "-v", "error", "-threads", "1", "-ss", f"{t + 0.4 / FPS:.4f}", "-i", str(p),
                              "-map", "0:v", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"],
                             check=True, capture_output=True).stdout
        want = [frame(sc, t + d / FPS).im for d in (0, 1)]
        got = Image.open(io.BytesIO(png)).convert("RGB")
        diff = min(sum(ImageStat.Stat(ImageChops.difference(got, w)).mean) / 3 for w in want)
        ok(diff < 3, f"{name} {t:.2f}s: picture differs by {diff:.2f} under {s!r}")
    print(f"movie {name}: {float(v['duration']):.2f} s, {v['nb_frames']} frames, {len(cues)} cues, no audio, {p.stat().st_size} bytes")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--movies", type=Path)
    a = ap.parse_args()
    for v in VIDEOS:
        check_captions(v)
        check_layout(v)
        if a.movies:
            check_movie(v, a.movies)
    check_data()
    print(f"OK {count} checks")


if __name__ == "__main__":
    main()
