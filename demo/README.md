# Demo

One command runs the whole system on the files in this folder:

1. the trained detector on three photos;
2. a real session recorded as an object history (detect, save, count, find moves);
3. the assistant's answers about that history, recorded with Claude;
4. the web page on that history.

## What is in this folder

Only this README is in Git. The rest is real photos and model weights, handed out with the
demo:

| Path | What it is |
| --- | --- |
| `model/yolo26s-counter-random-relabeled-flipud-2026-10-28-1280-e15.pt` | The trained detector: YOLO26s fine-tuned on counter photos (1280 px, 15 epochs). SHA-256 starts `57f3572d41b0`. Training and scores: [docs/detector-results.md](../docs/detector-results.md). |
| `images/kitchen-1.jpg` to `kitchen-3.jpg` | Three test-split photos, one from each of three kitchens. Downscaled to 2048 px, with EXIF and GPS removed. |
| `sessions/video-2026-12-09-160330-r2/` | 36 still photos picked from a phone video recorded on 9 December 2026, after the detector was trained. `manifest.csv` holds their capture times. |
| `recorded-answers.json` | Three questions asked of the session's history with Claude on 13 December 2026, with the full answers and the lookups behind them. |
| `output/`, `history/` | What the demo wrote. Each run replaces them. |

## Run it

You need [uv](https://docs.astral.sh/uv/), Node.js 22+ and pnpm 10. Then one command, from the
repository root, installs everything on the first run and starts the demo:

```sh
uv run --no-env-file --all-packages --extra cpu python -m objhist_service.full_demo
```

With an NVIDIA GPU, use `--extra cu130` in place of `--extra cpu`. The first run downloads
PyTorch and the web app's packages, so it takes a few minutes; later runs start at once.
`--no-env-file` keeps `uv` from requiring a `.env` file.

The terminal explains as it goes. Each step prints what it does and what its result shows,
then a spinner while it works, then its output. The steps are:

1. **The detector on `images/`.** One line per photo: each object found and how sure the
   detector is (1.00 is certain). Copies with the boxes drawn go to `output/`. On
   13 December 2026 each photo showed all seven items in its hand labels: 2 cups, a fork, a
   glass, a knife, a plate and a spoon.

   ```
   kitchen-1.jpg: knife 0.97, plate 0.97, cup 0.97, fork 0.96, cup 0.96, glass 0.95, spoon 0.94
   kitchen-2.jpg: cup 0.97, spoon 0.97, glass 0.96, plate 0.94, fork 0.93, knife 0.91, cup 0.82
   kitchen-3.jpg: cup 0.98, glass 0.97, spoon 0.97, fork 0.96, cup 0.96, plate 0.93, knife 0.92
   ```

2. **The detector on all 36 session photos.** It runs the way the history uses it: one 1280 px
   pass, overlapping boxes merged, confidence at least 0.25. The boxes go to a JSON file.
3. **One session photo, as the detector saw it.** The first photo with its boxes drawn (in
   `output/video-2026-12-09-160330-r2/`), and its boxes from the JSON file as a table:

   ```
   class   confidence  where         box in pixels (left, top) to (right, bottom)
   cup           0.96  top           (1431, 106) to (1949, 674)
   glass         0.97  left          (569, 570) to (1070, 1134)
   plate         0.97  centre        (1212, 676) to (2524, 1535)
   ...
   ```

4. **Saving.** The detections go into a new SQLite history, `history/history.sqlite`.
5. **Counting.** The tracker records what was put down and taken away.
6. **Moves.** A second tracker run records what moved.
7. **The recorded history.** The photos are snapshots, so each change is the interval between
   the last photo before it and the first photo after it:

   ```
   Session video-2026-12-09-160330-r2: 36 photos on December 9, 4:03:31 pm to 4:05:02 pm (UTC-05:00)
     at the first photo: cup 2, fork 1, glass 1, knife 1, plate 1, spoon 1
     between 4:03:31 pm and 4:03:34 pm: spoon taken away (1 -> 0)
     between 4:03:36 pm and 4:03:39 pm: fork taken away (1 -> 0)
     ...
     at the last photo: cup 2, fork 1, glass 1, knife 1, plate 1, spoon 1
     22 changes; 0 moves on the counter
   ```

8. **The assistant, in recorded answers.** Three questions asked of this same history with
   Claude, saved in `recorded-answers.json`, so they show without a Claude key. Each shows the
   answer, the read-only lookups it made, and how many of its times and counts a check found in
   those lookups. The demo refuses them if the detector differs from the one they were asked of.
   Asked live, the answers can be worded differently.

9. **The web page.** On the first run it installs the web app's packages. It then starts the
   history service and the web app, with their logs in `history/logs/`, and opens
   http://127.0.0.1:3000/app. The terminal says what to try on the page:
   - step through the 36 photos with their boxes;
   - see the 22 changes on the **Changes** tab;
   - compare any two photos on the **Compare** tab;
   - ask questions on the **Ask** tab.

   Press **Ctrl+C** to stop the page and the service.

Steps 1 to 7 took about 25 seconds on an RTX 5070 laptop GPU. A CPU takes a few seconds a
photo. The web app's first start can take a minute while it compiles.

To skip the web page, run with `--no-web`; with `--no-browser`, the page starts but no browser
tab opens.

The web page uses ports 8000 and 3000. If the app already runs there, stop it first: Next.js
runs only one dev server per project. To open the recorded history by hand instead, start the
service and the web app in two terminals:

```sh
uv run --env-file demo/history/service.env uvicorn --factory objhist_service.main:create_app --port 8000
pnpm --filter @objhist/web dev
```

**The Ask tab** answers questions such as "when was the plate taken away?" from the history. It
needs a Claude key: put `ANTHROPIC_API_KEY=...` in a `.env` file in the repository folder. Without
one, the page says the assistant is not set up and everything else still works. A key added or
corrected while the demo runs is used once the page is reloaded; there is no need to restart.

## What this shows and what it does not

- There is no record of what really happened in the 9 December video. The 22 changes are what
  the system recorded, not a scored result. Scores are in
  [docs/detector-results.md](../docs/detector-results.md).
- The three photos are from the test split of a split made by photo. Very similar photos from
  the same moment can be in the training data. So they show the detector working, not how
  accurate it would be in a new kitchen. The detector results file reports a test in a kitchen
  it had never seen.
