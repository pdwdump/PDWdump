# pdw3 — Calendar-First Forensic Discourse Intelligence (GitHub Pages)

Static, GitHub Pages-ready successor to `pdw2`. Reads `pdw2/patriots.db` (1.5 GB) and builds a **hybrid trimmed + sharded** dataset paired with a completely rethought, low-clutter investigative interface focused on surfacing **bots, power/shadow rings, mod behavior & removals, and vote irregularities**.

## Data Trimming & Sharding

Running `python3 build.py` compresses the 1.52 GB source database into **~300 MB total (~80% smaller)** split across:

- **Precomputed JSON shards (`docs/data/`, ~15.5 MB total)** — instant UI load:
  - `manifest.json` — global calendar index (208 days), weekly HHI trend, and Signal Radar summaries.
  - `authors.json` — 6,506 profiled accounts with transparent Bot, Power/Shadow, and Vote Irregularity scores + 24h UTC circadian vectors.
  - `months/YYYY-MM.json` — monthly operations briefs (7×24 placement heatmaps, lifecycle, removal asymmetry by account age, sticky reply cliques, domain sticky-rates).
  - `days/YYYY-MM-DD.json` — daily dossiers (hourly timeline, real stickies with TTL/duration/lift/score curves, flagged posts, comment vote-spikes, moderator/nuke removals with text).
- **Trimmed Monthly SQLite shards (`docs/data/db/YYYY-MM.sqlite`, 2.9–45.7 MB each)** — loaded lazily in-browser via `sql.js` WASM for deep drill-downs and ad-hoc SQL:
  - Drops `users.raw_about` (53 MB) and bulk low-signal `comments.raw_content` (98.5% of comment text trimmed; retains full text for all removed, mod/admin, high-score `≥30`, heavily downvoted `≤-5`, or controversial `↓≥10` comments).
  - Deduplicates `post_snapshots` to high-signal/sticky/flagged posts only.
  - Replaces 4.5M raw `comment_snapshots` with pre-detected `comment_spikes` (`|Δscore| ≥ 15` or `Δdown ≥ 8`).

## Rebuild & Local Preview

```bash
# Rebuild all JSON + monthly SQLite shards from pdw2
python3 build.py

# Fast JSON-only rebuild (reuses existing .sqlite shards)
python3 build.py --skip-shards

# Preview locally
python3 -m http.server -d docs 8080
```

## GitHub Pages Deployment

1. Push this repo to GitHub (all files are < 50 MB, well below GitHub's 100 MB file limit).
2. In **Settings → Pages**, set **Source** to **Deploy from a branch**, branch `main`, folder `/docs`.
