# PDWdump

Static forensic explorer for scraped **patriots.win** post, comment, sticky, and moderation data. Runs as a client-side web app with no backend server, hosted directly on GitHub Pages.

## Live Site

- **GitHub Pages:** <https://pdwdump.github.io/PDWdump/>

## What It Covers

- **Overview & Shift Analysis:** Corpus summary, editorial sticky concentration (Herfindahl-Hirschman Index), and hourly sticky/posting shift heatmaps.
- **Macro Trends:** Weekly comment volume, active participants, score trajectories, and participant turnover (new vs. returning vs. departed).
- **Timespan Explorer:** Date-range and single-day activity inspector with automatic hourly/daily/weekly granularity, jog controls, top posts, and most-commented threads.
- **Narrative Pulse:** Daily keyword and topic volume heatmaps normalized against total daily activity.
- **Burners & Walkaways:** Account lifecycle breakdown separating mod removals/nukes, automod filters, silent departures, and surging new accounts.
- **Bots, Repeaters, Snipers & Shills:** Algorithmic detection of flat 24/7 cadence, copy-paste repetition, fast post/sticky sniping, and single-domain / `@handle` / topic promotion.
- **Vote Irregularities:** Silent score boosts (compared against sticky vs. non-sticky baselines), flat-discussion score jumps, and fast comment vote spikes.
- **Domains & X Handles:** External link domains and extracted X/Twitter `@handles` ranked by volume, sticky rate, and submitter concentration.
- **User Directory:** Sortable, filterable directory of all profiled accounts (`≥ 5` comments or `≥ 2` posts) with taxonomy badges, estimated timezone, 24-hour clock, and weekly activity sparklines.
- **Top & Viral Comments:** Daily comment/removal charts, top commenters, removal-rate audits by account age, and fast comment vote-bomb scatter plots.
- **Evidence Drawer:** Slide-over dossier for any user or post, showing circadian activity, top/removed comments, score-vs-comment trajectories, and thread comments.

## Architecture

Everything under `docs/` is static and served directly by GitHub Pages:

```text
build.py                  # Orchestrates analysis and shard generation
pipeline/
  forensics.py            # Author scoring, taxonomy, narratives, vitality, vote anomalies
  shard_db.py             # Builds indexed monthly SQLite shards
docs/
  index.html              # Single-page app shell
  css/styles.css          # Dark theme & layout
  js/
    api.js                # Binary table decoder, shard cache, HTTP Range SQLite loader
    app.js                # Router, global date span, quick search
    charts.js             # Chart.js wrappers
    drawer.js             # User & post evidence drawer
    views/                # Individual view modules
  vendor/sql.js-httpvfs/  # Vendored HTTP Range-Request SQLite WASM worker
  data/
    core.json             # Initial boot manifest (calendar, totals, weekly vitality)
    ops.json              # Moderators, vote anomalies, shift heatmap
    narratives.json       # Daily narrative pulse series
    domains.json          # Domains & X handle tables
    posts_hub.json        # Indexed notable posts
    authors/
      table.bin           # Binary Struct-of-Arrays user table (PDW1) + 4-bit sparklines
      reasons.json        # Flagged-user forensic reason strings
      by_hash/00..3f.json # 64 hash buckets for full single-user profiles
    author_top/           # 64 hash buckets for per-user top/removed comments & posts
    days/YYYY-MM-DD.json  # Per-day Timespan Explorer shards
    db/YYYY-MM.sqlite     # Indexed monthly SQLite shards (queried via HTTP Range requests)
```

### Bandwidth Design

- **Binary User Table (`table.bin`):** All profiled users are packed into a single little-endian Struct-of-Arrays binary file with string dictionaries, a tag bitmask, and 4-bit nibble-packed 24h/weekly sparklines. One fetch powers the User Directory, Bots/Shills, Burners, Top Commenters, Removals, and `/` Quick Search.
- **HTTP Range-Request SQLite:** Opening a post in the Evidence Drawer queries the corresponding monthly `.sqlite` shard over HTTP `Range` requests (`sql.js-httpvfs`), fetching only the needed B-tree pages (~40–150 KB) instead of downloading the full monthly database. On local servers that do not advertise `Accept-Ranges: bytes`, it falls back automatically to `sql.js`.
- **64-Bucket Hash Shards:** Clicking a user fetches one hash bucket from `authors/by_hash/` and `author_top/` rather than loading full-corpus JSON.

## Building & Running Locally

Requires Python 3.10+ (standard library only) and a source `patriots.db` SQLite database.

```bash
# Full build (JSON/binary shards + monthly SQLite shards)
python3 build.py --db /path/to/patriots.db

# Rebuild JSON and binary shards only, keeping existing monthly .sqlite files
python3 build.py --db /path/to/patriots.db --skip-shards

# Serve locally
python3 -m http.server -d docs 8090
```

Then open <http://localhost:8090>.
