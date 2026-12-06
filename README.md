# PDWdump

Static forensic explorer for scraped **patriots.win** post, comment, sticky, and moderation data. Runs as a client-side web app with no backend server, hosted directly on GitHub Pages.

## Live Site

- **GitHub Pages:** <https://pdwdump.github.io/PDWdump/>

## Links

Every screen has a URL: `#/<view>/<subtab>?<state>`. The URL covers the time span (`span=30d`, or `from=`/`to=`), view state (selected term, Emerging window `win=`/`endDay=`, sorts, filters) and any open drawer (`open=u:<user>`, `open=x:<handle>`, `open=p:<id>:<month>:<uuid>`). Copy the address bar to share exactly what you're looking at; Back/Forward step through views, subtabs and drawers. Example: `#/narratives/Emerging?endDay=2026-11-08&selectedTerm=Lula`.

## What It Covers

The archive is scraped hourly and sticky flags are only partially observed, so every view is built on signals the scrape captures reliably: exact comment/post timestamps, comment text, reply threading, removal status, and medians over many hourly snapshots. Sticky counts are shown as lower bounds.

- **Overview:** Corpus summary, daily activity chart, and a Key Findings panel linking into the views below.
- **Macro Trends / Timespan Explorer:** Weekly volume, participants, scores and turnover; date-range and single-day inspector.
- **Sticky Economy:** What a sticky is worth (stickied vs. never-stickied score curves for posts that started small), when mods pick posts, repost races (whose copy of a contested story gets stickied), the modpet ledger, and weekly sticky concentration.
- **Moderation:** Removal mix over time (filter / mod / nuke / self-delete), removal rates by who is being replied to, nuke events, most-removed threads, and removal by account age.
- **Campaigns & Evasion:** Identical comment scripts posted by many accounts (raids vs. shared memes), ban-evasion chains linked by shared scripts and vocabulary, and auto-generated usernames.
- **User Directory / Bots & Shills / Burners & Walkaways:** Taxonomy badges (power, mod, modpet, bot, shill, troll, burner, campaign, chain), single-source shills, clockwork schedules (day-to-day clock consistency, repeated per-hour counts, burstiness), seconds-apart batch posting, copy-paste repeaters, /new snipers, and account lifecycles.
- **Community Health:** Newcomer retention cohorts, voice concentration, most-replied-to users, and two-way conversation pairs.
- **Threads & Scores:** Score-by-age curves per content type, thread lifespans, the early-comment advantage, and thread depth.
- **Domains & X Handles:** Link sources ranked by volume and submitter concentration, plus rising and fading sources month over month.
- **Top Comments:** Most-upvoted comments, top commenters, most-removed users.
- **Narrative Pulse:** *Emerging* (topics rising against the prior 8 weeks: small ones that doubled, or big ones with a statistically large rise), *Stories* (auto-discovered each build from bursts of names/phrases in post titles, see `forensics/stories.py`), and a daily Story Timeline, and tracked themes (Community Slang, Factions & Figures, Groups & Identity, Government & Investigations, Opposition Figures, Policy & Issues, World & Economy) with top headlines per term. Emerging can be stepped back through time in 7/14/30-day windows.
- **Evidence Drawer:** Slide-over dossier for any user or post.

## Architecture

Everything under `docs/` is static and served directly by GitHub Pages:

```text
build.py                  # Orchestrates analysis and shard generation
forensics/
  metrics.py              # Author scoring, taxonomy, narratives, vitality
  stories.py              # Auto-discovered news stories for the Narrative Pulse
  insights.py             # Sticky economy, moderation, campaigns, community, thread dynamics
  shards.py               # Builds indexed monthly SQLite shards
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
    ops.json              # Moderators, removal sources, removal by account age
    sticky.json           # Sticky Economy (value curves, races, ledger)
    moderation.json       # Moderation view
    campaigns.json        # Scripts, campaigns, evasion chains, generated names
    community.json        # Retention, concentration, reply pairs
    dynamics.json         # Score curves, thread timing, early advantage
    x/000..1ff.json       # @X handle rundowns (posts linking each handle) for the handle drawer
    narratives.json       # Daily narrative pulse series
    domains.json          # Domains & X handle tables
    posts_hub.json        # Indexed notable posts
    authors/
      table.bin           # Binary Struct-of-Arrays user table (PDW3) + 4-bit sparklines
      reasons.json        # Flagged-user forensic reason strings
      by_hash/000..1ff.json # 512 hash buckets for full single-user profiles
    author_top/           # 512 hash buckets for per-user top/removed comments & posts
    days/YYYY-MM-DD.json  # Per-day Timespan Explorer shards
    db/YYYY-MM.sqlite.png # Monthly SQLite shards, queried page-by-page via HTTP Range requests.
                          # ".png" because GitHub Pages gzips other types and then applies byte
                          # ranges to the compressed stream; images are served uncompressed.
                          # Comments are clustered by thread so a thread is a few contiguous reads.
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

# Routine update: JSON + only the current month's SQLite shard (keeps git history small)
python3 build.py --db /path/to/patriots.db --shards latest

# Serve locally (with HTTP Range support, like GitHub Pages)
python3 serve.py
```

Then open <http://localhost:8090>.
