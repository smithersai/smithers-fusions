# smithers-fusions videos

Three silent, captioned videos at 1280x720 and 30 fps, drawn with Pillow and encoded with ffmpeg.

| Video | Question it answers | Scenes |
| --- | --- | --- |
| state | Where does the project stand on 25 December 2026? | `scenes_state.py` |
| product | How do I take one change through the coding loop, and how do I know it worked? | `scenes_product.py` |
| engineering | What happens inside one `runFusion()` call? | `scenes_engineering.py` |

Captions are drawn into the picture, carried as an optional subtitle track, and written to `captions/*.vtt`
for a later voiceover. Movies are not committed. Sources are in [CITATIONS.md](CITATIONS.md).

## Render and check

```sh
pip install -r requirements.txt
for v in state product engineering; do python3 render.py $v --out /tmp/movies; done
python3 check.py --movies /tmp/movies
python3 render.py product --still 30 --out /tmp/stills   # one frame
```

Rendered with Python 3.13, Pillow 13.0.0, ffmpeg 6.1.1 (libx264, mov_text), Inter and DejaVu Sans Mono.
Set `VIDEO_SANS_DIR` and `VIDEO_MONO_DIR` if the fonts live elsewhere.

## Rerun the examples

Needs Bun 1.3 or later (recorded with 1.4.5) and `bun install --frozen-lockfile` at the repository root.
No account, key or model call is used.

```sh
python3 example/run_loop.py --work /tmp/loop-new        # product video, writes data/loop.json
SMITHERS_LOG_LEVEL=none bun example/trace_fuse.ts > data/trace.json
python3 collect_state.py                                # registry counts and git history
```

`collect_state.py` needs the full git history. To repeat the 0.1.0 comparison, install `smithers-fusions@0.1.0`
in an empty directory and pass its `dist/index.js`:

```sh
SMITHERS_LOG_LEVEL=none bun example/trace_fuse.ts --module /abs/node_modules/smithers-fusions/dist/index.js \
  > data/trace-npm-0.1.0.json
```

New data changes numbers on screen. Some headlines and captions state conclusions, so reread them, then run
`render.py --vtt` and `check.py`.

## Limits

- The panelists, judge and synthesizer are scripted programs. Nothing here measures answer quality or model latency.
- The peer packages are a selection from two registry searches, not a market survey.
- Lean proofs, SMT proofs and the full fuzz campaign were not rerun. The video attributes those figures to the project.
- `data/checks.json` is a hand-written record of the test, audit and type-check runs.
- At this commit `plan`, `implement`, `review` and `fix` printed their result but did not exit. One `plan` was still
  running after 300 seconds. `run_loop.py` stops each after 5 seconds.
