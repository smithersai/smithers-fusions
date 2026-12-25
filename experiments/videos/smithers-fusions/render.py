#!/usr/bin/env python3
"""Render the videos. No audio is ever added.

  python3 render.py state|product|engineering --out DIR   one MP4 plus captions
  python3 render.py --vtt                                 rewrite captions/*.vtt only
  python3 render.py state --still 12.5 --out DIR          one PNG at 12.5 s
"""
import argparse
import importlib
import subprocess
from pathlib import Path

from vlib import FPS, H, W, duration, frame, vtt

HERE = Path(__file__).resolve().parent
VIDEOS = ("state", "product", "engineering")


def scenes(name: str):
    return importlib.import_module(f"scenes_{name}").SCENES


def write_vtt(name: str) -> Path:
    p = HERE / "captions" / f"{name}.vtt"
    p.parent.mkdir(exist_ok=True)
    p.write_text(vtt(scenes(name)))
    return p


def render(name: str, out: Path) -> Path:
    sc = scenes(name)
    subs = write_vtt(name)
    mp4 = out / f"smithers-fusions-{name}.mp4"
    total = round(duration(sc) * FPS)
    # Captions are drawn into the picture and also carried as a selectable
    # subtitle track, off by default so they are not shown twice.
    cmd = ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS),
           "-i", "-", "-i", str(subs), "-map", "0:v", "-map", "1:s", "-an", "-c:v", "libx264", "-preset", "medium",
           "-crf", "18", "-pix_fmt", "yuv420p", "-threads", "1", "-c:s", "mov_text", "-disposition:s:0", "0",
           "-metadata:s:s:0", "language=eng", "-movflags", "+faststart", str(mp4)]
    enc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for i in range(total):
        enc.stdin.write(frame(sc, i / FPS).im.tobytes())
    enc.stdin.close()
    if enc.wait():
        raise SystemExit("ffmpeg failed")
    return mp4


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("video", nargs="?", choices=VIDEOS)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--vtt", action="store_true")
    ap.add_argument("--still", type=float)
    a = ap.parse_args()
    if a.vtt:
        for v in VIDEOS:
            print(write_vtt(v))
        return
    if not a.video or not a.out:
        ap.error("give a video name and --out DIR")
    a.out.mkdir(parents=True, exist_ok=True)
    if a.still is not None:
        p = a.out / f"{a.video}-{a.still:g}.png"
        frame(scenes(a.video), a.still).im.save(p)
        print(p)
    else:
        print(render(a.video, a.out))


if __name__ == "__main__":
    main()
