"""Small drawing kit: 1280x720 frames with Pillow, encoded by ffmpeg."""
from __future__ import annotations

import functools
import os
from dataclasses import dataclass
from typing import Callable

from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1280, 720, 30
BODY_BOTTOM = 612  # scene content stays above; captions live below
BG, INK, MUTED, RULE = "#F3F6F9", "#13202E", "#526274", "#C9D3DD"
CARD, CODE_BG, CODE_FG, CODE_DIM = "#FFFFFF", "#13202E", "#E8EEF4", "#9DB0C2"
BLUE, AMBER, GREEN, RED = "#1D5FD1", "#A65A00", "#0B7A55", "#C2282D"
LBLUE, LAMBER, LGREEN, LRED = "#8CB8FF", "#FFC46B", "#7FE0BC", "#FF9C9C"

FONT_DIRS = {
    "sans": os.environ.get("VIDEO_SANS_DIR", "/usr/share/fonts/opentype/inter"),
    "mono": os.environ.get("VIDEO_MONO_DIR", "/usr/share/fonts/truetype/dejavu"),
}
FACES = {"r": "Inter-Regular.otf", "m": "Inter-Medium.otf", "b": "Inter-SemiBold.otf"}


@functools.lru_cache(None)
def font(size: int, face: str = "r") -> ImageFont.FreeTypeFont:
    if face.startswith("mono"):
        name = "DejaVuSansMono-Bold.ttf" if face == "monob" else "DejaVuSansMono.ttf"
        return ImageFont.truetype(f"{FONT_DIRS['mono']}/{name}", size)
    return ImageFont.truetype(f"{FONT_DIRS['sans']}/{FACES[face]}", size)


def rgb(c: str) -> tuple[int, int, int]:
    return tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))


def mix(a: str, b: str, k: float) -> tuple[int, int, int]:
    """k=1 gives a, k=0 gives b."""
    k = min(1.0, max(0.0, k))
    return tuple(round(x * k + y * (1 - k)) for x, y in zip(rgb(a), rgb(b)))


def ease(t: float, start: float, dur: float = 0.5) -> float:
    k = min(1.0, max(0.0, (t - start) / dur))
    return 1 - (1 - k) ** 3


@functools.lru_cache(None)
def round_mask(w: int, h: int, r: int) -> Image.Image:
    m = Image.new("L", (w * 4, h * 4), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, w * 4 - 1, h * 4 - 1), r * 4, fill=255)
    return m.resize((w, h), Image.LANCZOS)


class Canvas:
    def __init__(self) -> None:
        self.im = Image.new("RGB", (W, H), BG)
        self.d = ImageDraw.Draw(self.im)
        self.boxes: list[tuple[tuple[float, float, float, float], str]] = []

    def text(self, x, y, s, size=24, face="r", color=INK, a=1.0, on=BG, anchor="la", maxw=None):
        """Draw one line. `on` is the colour behind it, used for fading."""
        if a <= 0.01:
            return x
        f = font(size, face)
        box = self.d.textbbox((x, y), s, font=f, anchor=anchor)
        if maxw is not None and box[2] - box[0] > maxw:
            raise ValueError(f"text too wide ({box[2] - box[0]:.0f} > {maxw}): {s!r}")
        self.d.text((x, y), s, font=f, fill=mix(color, on, a), anchor=anchor)
        self.boxes.append((box, s))
        return box[2]

    def rect(self, x, y, w, h, fill=CARD, a=1.0, r=10, on=BG, outline=None):
        if a <= 0.01 or w < 1 or h < 1:
            return
        x, y, w, h = round(x), round(y), round(w), round(h)
        r = min(r, w // 2, h // 2)
        if outline:
            self.im.paste(mix(outline, on, a), (x, y), round_mask(w, h, r))
            self.im.paste(mix(fill, on, a), (x + 2, y + 2), round_mask(w - 4, h - 4, max(r - 2, 0)))
        else:
            self.im.paste(mix(fill, on, a), (x, y), round_mask(w, h, r))

    def line(self, pts, color=RULE, width=2, a=1.0, on=BG):
        if a > 0.01:
            self.d.line(pts, fill=mix(color, on, a), width=width, joint="curve")

    def arrow(self, x0, y0, x1, y1, color=MUTED, k=1.0, width=3):
        """Straight arrow that grows as k goes 0 to 1."""
        if k <= 0.02:
            return
        x, y = x0 + (x1 - x0) * k, y0 + (y1 - y0) * k
        n = max(1e-6, ((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5)
        ux, uy = (x1 - x0) / n, (y1 - y0) / n
        self.d.line((x0, y0, x - ux * 6, y - uy * 6), fill=rgb(color), width=width)
        self.d.polygon([(x, y), (x - ux * 12 - uy * 6, y - uy * 12 + ux * 6),
                        (x - ux * 12 + uy * 6, y - uy * 12 - ux * 6)], fill=rgb(color))

    def title(self, s, t, sub=None):
        self.text(60, 40, s, 38, "b", a=ease(t, 0, 0.4), maxw=1160)
        if sub:
            self.text(60, 92, sub, 22, "r", MUTED, a=ease(t, 0.15, 0.4), maxw=1160)

    def node(self, x, y, w, h, label, sub=None, color=BLUE, a=1.0, size=24):
        self.rect(x, y, w, h, CARD, a, outline=color)
        cy = y + h / 2
        self.text(x + w / 2, cy - (13 if sub else 0), label, size, "b", color, a, CARD, "mm", w - 20)
        if sub:
            self.text(x + w / 2, cy + 16, sub, 18, "r", MUTED, a, CARD, "mm", w - 16)

    def code(self, x, y, w, lines, a=1.0, size=20, lead=30, pad=20, header=None):
        """lines: str, or (str, colour), or a list of (str, colour) runs."""
        top = pad + (34 if header else 0)
        h = top + lead * len(lines) + pad - 6
        self.rect(x, y, w, h, CODE_BG, a)
        if header:
            self.text(x + pad, y + 14, header, 18, "r", CODE_DIM, a, CODE_BG, maxw=w - 2 * pad)
        for i, ln in enumerate(lines):
            runs = [(ln, CODE_FG)] if isinstance(ln, str) else [ln] if isinstance(ln, tuple) else ln
            cx = x + pad
            for s, col in runs:
                self.text(cx, y + top + i * lead, s, size, "mono", col, a, CODE_BG, maxw=x + w - pad - cx)
                cx += font(size, "mono").getlength(s)
        return h


@dataclass
class Scene:
    name: str
    draw: Callable  # draw(canvas, t, q) where q[i] is the start of cue i
    cues: list  # (caption, seconds)

    @property
    def dur(self) -> float:
        return sum(s for _, s in self.cues)

    @property
    def starts(self) -> list[float]:
        out, t = [], 0.0
        for _, s in self.cues:
            out.append(t)
            t += s
        return out


def wrap(s: str, f, maxw: int) -> list[str]:
    lines, cur = [], ""
    for word in s.split():
        nxt = f"{cur} {word}".strip()
        if f.getlength(nxt) <= maxw:
            cur = nxt
        else:
            lines.append(cur)
            cur = word
    return [*lines, cur]


def duration(scenes: list[Scene]) -> float:
    return sum(s.dur for s in scenes)


def cue_list(scenes: list[Scene]) -> list[tuple[float, float, str]]:
    out, t = [], 0.0
    for s in scenes:
        for text, dur in s.cues:
            out.append((t, t + dur, text))
            t += dur
    return out


def frame(scenes: list[Scene], t: float) -> Canvas:
    base = 0.0
    for i, s in enumerate(scenes):
        if t < base + s.dur or i == len(scenes) - 1:
            break
        base += s.dur
    local = t - base
    c = Canvas()
    s.draw(c, local, s.starts)
    k = max(j for j, q in enumerate(s.starts) if q <= local + 1e-9)
    f = font(26, "m")
    lines = wrap(s.cues[k][0], f, 1120)
    if len(lines) > 2:
        raise ValueError(f"caption needs {len(lines)} lines: {s.cues[k][0]!r}")
    c.d.rectangle((0, 622, W, H), fill=rgb(INK))
    y0 = 671 - 17 * (len(lines) - 1)
    for j, ln in enumerate(lines):
        c.text(W / 2, y0 + 34 * j, ln, 26, "m", "#FFFFFF", on=INK, anchor="mm")
    return c


def stamp(t: float) -> str:
    ms = round(t * 1000)
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d}.{ms % 1000:03d}"


def vtt(scenes: list[Scene]) -> str:
    body = "\n".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{txt}\n" for i, (a, b, txt) in enumerate(cue_list(scenes), 1))
    return f"WEBVTT\n\n{body}"
