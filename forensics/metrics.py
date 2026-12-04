"""Core forensic analytics engine for pdw3 (v2).

Reads pdw2's patriots.db (read-only) and computes:
  1. Nuanced behavioral taxonomy:
     - mod / admin / pro (official site flags & curated mods)
     - modpet (anointed sticky VIPs / assumed mod alts)
     - bot (selective mechanical cadence, copy-paste boilerplate, zero-comment RSS feeders, sub-60s snipers)
     - shill (single-domain or single-@x_handle monoculture pushers)
     - troll (heavy mod-removal / nuke magnets & banned provocateurs)
     - shadow (tightly scoped: lasting accounts getting away with covert boosts/cliques, or clean walkaways)
     - power (organic high-volume community regulars)
     - regular
  2. End-of-life status for inactive accounts (dark >= 14d):
     - banned (final comments wiped by nuke/moderator)
     - muzzled (final comments caught by communityFilter / Pending shadowban)
     - silent (cleanly stopped posting/commenting without ban/filter signature)
     - active (seen within last 14d)
  3. Platform Vitality & Decline series (weekly & monthly volume, unique authors, post/comment score decay, churn)
  4. Domain ecosystem & X/Twitter @handle extraction + single-source shill mapping
  5. Per-author All-Time Top Upvoted Comments (with full text!) & Top Posts sharded into 16 hash buckets
"""
from __future__ import annotations

import hashlib
import heapq
import math
import re
import sqlite3
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any

from . import KNOWN_MODERATORS, SCORE_STICKY_THRESHOLD

FAST_CSPIKE_MAX_MS = 75 * 60 * 1000
FAST_CSPIKE_MIN_DELTA = 30

X_HANDLE_RE = re.compile(
    r"(?:https?://)?(?:www\.|mobile\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|nitter\.net)/([A-Za-z0-9_]{1,30})(?:/|\?|$)",
    re.IGNORECASE,
)
X_IGNORE_PATHS = {
    "i",
    "intent",
    "search",
    "home",
    "explore",
    "hashtag",
    "share",
    "settings",
    "messages",
    "notifications",
    "compose",
    "tos",
    "privacy",
}

GENERIC_HOST_DOMAINS = {
    "twitter.com",
    "x.com",
    "media.scored.co",
    "media.patriots.win",
    "patriots.win",
    "www.youtube.com",
    "youtube.com",
    "youtu.be",
    "m.youtube.com",
    "rumble.com",
    "archive.ph",
    "archive.is",
    "i.imgur.com",
    "imgur.com",
}

# Curated political focus, institutional, emotional & meta terms (fuzzy regex stems/variants)
# Tracked weekly across post titles + comments for the Narrative & Sentiment Pulse heatmap.
# Table replacing non-alphanumeric chars with spaces for fast exact-word tokenization (avoids 'ai' in 'said', 'ice' in 'nice', 'arch' in 'march')
_NON_ALNUM_TRANS = str.maketrans(
    "".join(chr(c) for c in range(128) if not chr(c).isalnum()),
    " " * sum(1 for c in range(128) if not chr(c).isalnum()),
)

# Curated ~72 merged, high-signal narrative & sentiment terms across 10 buckets.
# Similar & low-frequency terms are merged so every row has strong weekly signal.
# Format: (Display Label, Bucket, exact_words_tuple, prefix_stems_tuple, multi_word_phrases_tuple)
# Consolidated, high-signal Narrative & Sentiment Pulse terms (6 tight categories, all >=2,000 mentions + Hegseth)
NARRATIVE_TERMS: list[tuple[str, str, tuple[str, ...], tuple[str, ...], tuple[str, ...]]] = [
    # 1. Politics & Factions
    ("Trump / GEOTUS", "Politics & Factions", ("trump", "trumps", "geotus"), (), ()),
    ("Vance / Rubio", "Politics & Factions", ("vance", "jdvance", "rubio"), (), ("jd vance",)),
    ("Hegseth", "Politics & Factions", ("hegseth",), (), ()),
    ("MAGA / America First", "Politics & Factions", ("maga", "magas", "americafirst"), (), ("america first",)),
    ("RINO / Uniparty", "Politics & Factions", ("rino", "rinos", "uniparty"), (), ("uni party",)),
    ("Thune / Speaker Johnson", "Politics & Factions", ("thune",), (), ("speaker johnson", "mike johnson")),
    ("Massie", "Politics & Factions", ("massie",), (), ()),
    ("Tucker", "Politics & Factions", ("tucker",), (), ("tucker carlson",)),

    # 2. Opponents & Culture
    ("Democrats", "Opponents & Culture", ("dem", "dems", "democrat", "democrats", "democratic"), (), ()),
    ("Leftists / Commies", "Opponents & Culture", ("leftist", "leftists", "libtard", "libtards", "commie", "commies", "communist", "communists", "communism"), (), ()),
    ("Antifa / Fake News", "Opponents & Culture", ("antifa", "fakenews"), (), ("fake news",)),
    ("Soros / Globalists", "Opponents & Culture", ("soros", "globalist", "globalists", "globalism", "wef", "davos"), (), ()),
    ("Mamdani", "Opponents & Culture", ("mamdani",), (), ()),
    ("Christian", "Opponents & Culture", ("christian", "christians", "christianity", "christ"), (), ()),
    ("Trans / DEI", "Opponents & Culture", ("trans", "transgender", "tranny", "trannies", "dei"), (), ()),

    # 3. Elections & Institutions
    ("Midterms / 2028", "Elections & Institutions", ("midterm", "midterms", "turnout", "2028"), (), ()),
    ("Election Fraud / Mail-in", "Elections & Institutions", ("rigged", "rigging", "mailin", "redistricting", "gerrymander", "gerrymandering"), (), ("stolen election", "election was stolen", "voter fraud", "election fraud", "mail in")),
    ("Voter ID / SAVE Act", "Elections & Institutions", ("voterid",), (), ("voter id", "save act")),
    ("SCOTUS / Shutdown", "Elections & Institutions", ("scotus", "alito", "shutdown", "shutdowns", "filibuster", "filibustering", "lameduck", "reconciliation"), (), ("supreme court", "shut down", "lame duck")),
    ("Impeachment", "Elections & Institutions", ("impeach", "impeached", "impeachment", "impeaching"), (), ()),
    ("Deep State / FBI / J6", "Elections & Institutions", ("deepstate", "fbi", "j6", "j6ers", "j6er"), (), ("deep state", "jan 6", "january 6")),
    ("Epstein / Vaccine", "Elections & Institutions", ("epstein", "vax", "vaxx", "vaxxed", "jab", "mrna"), ("vaccin",), ()),

    # 4. Immigration
    ("Illegals / Asylum", "Immigration", ("illegal", "illegals", "asylum"), (), ("illegal alien", "illegal aliens")),
    ("Deportations / Remigration", "Immigration", ("remigration", "remigrate"), ("deport",), ()),
    ("ICE / Border", "Immigration", ("ice", "border", "borders"), (), ("ice raid", "ice raids", "sanctuary city", "sanctuary cities", "sanctuary state")),
    ("H1B / Birthright / Somali", "Immigration", ("h1b", "h1bs", "birthright", "somali", "somalis", "somalia", "somalian"), (), ("h 1b", "birthright citizenship")),

    # 5. Foreign Policy
    ("Israel / Netanyahu", "Foreign Policy", ("israel", "israeli", "israelis", "netanyahu", "bibi"), (), ()),
    ("AIPAC / Zionist", "Foreign Policy", ("aipac",), ("zionis",), ()),
    ("Iran", "Foreign Policy", ("iran", "iranian", "iranians"), (), ()),
    ("China", "Foreign Policy", ("china", "chinese", "ccp"), (), ()),
    ("Russia", "Foreign Policy", ("russia", "russian", "russians", "putin"), (), ()),
    ("Ukraine", "Foreign Policy", ("ukraine", "ukrainian", "ukrainians", "zelensky", "zelenskyy"), (), ()),
    ("Venezuela", "Foreign Policy", ("venezuela", "venezuelan", "venezuelans", "maduro"), (), ()),

    # 6. Economy, Tech & Mood
    ("Economy / Jobs / Tariffs", "Economy, Tech & Mood", ("economy", "economic", "recession", "job", "jobs", "unemployment"), ("tariff",), ()),
    ("Inflation / Housing", "Economy, Tech & Mood", ("inflation", "inflationary", "housing", "mortgage", "mortgages"), (), ("gas price", "gas prices", "price of gas", "interest rate", "interest rates", "rate cut", "home prices")),
    ("AI / Data Center", "Economy, Tech & Mood", ("ai", "llm", "chatgpt", "openai", "datacenter", "datacenters"), (), ("artificial intelligence", "data center", "data centers")),
    ("Civil War", "Economy, Tech & Mood", (), (), ("civil war",)),
    ("Winning / Based", "Economy, Tech & Mood", ("winning", "based"), (), ()),
    ("Shill / Glowie / Fed", "Economy, Tech & Mood", ("shill", "shills", "shilling", "glowie", "glowies", "glowpost", "glowposting", "fed", "feds", "fedpost", "fedposting"), (), ("glow post", "fed post")),
    ("Doomer / Cope", "Economy, Tech & Mood", ("doomer", "doomers", "doomerism", "dooming", "blackpill", "blackpilled", "blackpilling", "cope", "coping", "copium", "nothingburger", "nothingburgers"), (), ("black pill", "nothing burger")),
]

# Pre-build O(1) word -> [term_name] lookup + stem list + multi-word phrase list for fast scanning
_EXACT_WORD_TO_TERMS: dict[str, list[str]] = defaultdict(list)
_STEM_TERMS: list[tuple[str, str]] = []
_PHRASE_TERMS: list[tuple[str, str]] = []
for _tname, _, _exacts, _stems, _phrases in NARRATIVE_TERMS:
    for _w in _exacts:
        _EXACT_WORD_TO_TERMS[_w].append(_tname)
    for _st in _stems:
        _STEM_TERMS.append((_st, _tname))
    for _ph in _phrases:
        _PHRASE_TERMS.append((_ph, _tname))


def _guess_timezone(hours_24: list[int], entropy: float, sleep_gap: int) -> tuple[str, int | None]:
    """Estimate user's likely timezone region from their 7-hour minimum-activity sleep trough.
    Assumes human sleep midpoint is ~04:00 local time. Returns (label, utc_offset).
    """
    tot = sum(hours_24)
    if tot < 40:
        return ("", None)
    if sleep_gap <= 1 and entropy >= 0.95 and tot >= 150:
        return ("24/7", None)
    # Circular 7-hour minimum window
    best_start = 0
    best_sum = 10**12
    for start in range(24):
        s = sum(hours_24[(start + k) % 24] for k in range(7))
        if s < best_sum:
            best_sum = s
            best_start = start
    trough_mid_utc = (best_start + 3) % 24
    # Local 04:00 == trough_mid_utc + offset  => offset = 4 - trough_mid_utc (wrapped to -11..+12)
    offset = ((4 - trough_mid_utc + 11) % 24) - 11
    sign = "+" if offset >= 0 else ""
    return (f"GMT{sign}{offset}", offset)


def _max_10h_concentration(hours_24: list[int]) -> tuple[float, int]:
    """Return (% of actions inside busiest 10-hour UTC block, start_hour_utc)."""
    tot = sum(hours_24)
    if tot <= 0:
        return (0.0, 0)
    best_s = 0
    best_h = 0
    for h in range(24):
        s = sum(hours_24[(h + k) % 24] for k in range(10))
        if s > best_s:
            best_s = s
            best_h = h
    return (round(100.0 * best_s / tot, 1), best_h)


def _scan_narrative_text(
    text: str,
    wk: str,
    day: str,
    term_weekly: dict[str, Counter[str]],
    term_daily: dict[str, Counter[str]],
    author: str | None = None,
    term_authors: dict[str, Counter[str]] | None = None,
    author_topics: dict[str, Counter[str]] | None = None,
) -> None:
    """Fast exact-word + stem + multi-word phrase matcher (avoids false substring hits)."""
    clean = text.lower().translate(_NON_ALNUM_TRANS)
    tokens = set(clean.split())
    hits: set[str] = set()
    for tok in tokens:
        matched = _EXACT_WORD_TO_TERMS.get(tok)
        if matched:
            hits.update(matched)
        if len(tok) >= 5:
            for st, tname in _STEM_TERMS:
                if tok.startswith(st):
                    hits.add(tname)
    padded = " " + " ".join(clean.split()) + " "
    for ph, tname in _PHRASE_TERMS:
        if (" " + ph + " ") in padded:
            hits.add(tname)
    for tname in hits:
        term_weekly[tname][wk] += 1
        term_daily[tname][day] += 1
        if author and author != "[unknown]":
            if term_authors is not None:
                term_authors[tname][author] += 1
            if author_topics is not None:
                author_topics[author][tname] += 1


def extract_x_handle(link: str | None) -> str | None:
    if not link or ("twitter.com" not in link and "x.com" not in link and "nitter" not in link):
        return None
    m = X_HANDLE_RE.search(link)
    if not m:
        return None
    h = m.group(1)
    if h.lower() in X_IGNORE_PATHS:
        return None
    return h.lower()


def classify_media_bucket(domain: str, link: str) -> str:
    d = (domain or "").lower()
    if not d:
        return "Self / Text"
    if "twitter.com" in d or d == "x.com" or "fxtwitter" in d or "vxtwitter" in d:
        return "X (Twitter)"
    if d in ("media.scored.co", "media.patriots.win") or d.endswith((".png", ".jpg", ".jpeg", ".webp", ".gif")):
        return "Image / Meme Host"
    if "youtube.com" in d or d == "youtu.be" or "rumble.com" in d or "videy.co" in d or "bitchute.com" in d or "5mind.com" in d:
        return "Video Platforms"
    if "archive." in d:
        return "Archive Links"
    if "truthsocial.com" in d or "substack.com" in d or "t.me" in d:
        return "Alt-Social / Substack"
    return "News & Blogs"


def author_bucket_id(author: str) -> str:
    h = 5381
    for ch in author:
        h = ((h * 33) + ord(ch)) & 0xFFFFFFFF
    return f"{h & 0x3F:02x}"  # '00'..'3f' (64 small buckets ~45 KB gz each)


def _day_str(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


def _week_str(ms: int) -> str:
    dt = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    iso_y, iso_w, _ = dt.isocalendar()
    return f"{iso_y}-W{iso_w:02d}"


def _utc_hour(ms: int) -> int:
    return int((ms // 3_600_000) % 24)


def _utc_dow(ms: int) -> int:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).weekday()


def _shannon_entropy_norm(counts: list[int]) -> float:
    tot = sum(counts)
    if tot <= 0:
        return 0.0
    h = 0.0
    for c in counts:
        if c > 0:
            p = c / tot
            h -= p * math.log2(p)
    return h / math.log2(len(counts))


def _median(vals: list[float]) -> float | None:
    if not vals:
        return None
    return float(statistics.median(vals))


def _age_cohort(age_days: float | None) -> str:
    if age_days is None or age_days < 0:
        return "unknown"
    if age_days <= 7:
        return "0-7d"
    if age_days <= 30:
        return "8-30d"
    if age_days <= 180:
        return "1-6m"
    if age_days <= 730:
        return "6m-2y"
    return "2y+"


def _trunc(s: str | None, n: int = 220) -> str:
    if not s:
        return ""
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1] + "…"


def _days_between(d1: str, d2: str) -> int:
    t1 = datetime.strptime(d1, "%Y-%m-%d")
    t2 = datetime.strptime(d2, "%Y-%m-%d")
    return (t2 - t1).days


class ForensicAnalyzer:
    """Loads shared lookup structures once and produces all JSON exports."""

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn
        self.users: dict[str, dict[str, Any]] = {}
        self.posts: dict[int, dict[str, Any]] = {}
        self.day_hireg_median: dict[str, float] = {}
        self.priv_map: dict[str, str] = {}
        self.api_mods: set[str] = set(KNOWN_MODERATORS)
        self.api_admins: set[str] = set()
        self.api_pros: set[str] = set()
        self.costicky_max: dict[str, int] = {}
        self.post_snaps_by_id: dict[int, list[tuple]] = {}
        self.comment_spikes: list[dict[str, Any]] = []
        self.author_profiles: dict[str, dict[str, Any]] = {}
        self.author_top_buckets: dict[str, dict[str, Any]] = defaultdict(dict)
        self.flagged_post_ids_by_month: dict[str, set[int]] = defaultdict(set)
        self.all_weeks: list[str] = []
        self.dataset_end_day: str = ""
        self.dataset_start_day: str = ""
        self.unique_post_authors_total: int = 0
        self.unique_cmt_authors_total: int = 0
        self.unique_all_authors_total: int = 0

    # ------------------------------------------------------------------
    # Stage 1: Base tables, X handle extraction & post-level aggregation
    # ------------------------------------------------------------------
    def load_base(self) -> None:
        print("  [1/6] Loading scraped users, posts & X/@handle extractions...")
        for r in self.conn.execute(
            "SELECT name, joined_relative, account_created_ms, post_score, comment_score, fetch_error FROM users"
        ):
            self.users[r[0]] = {
                "joined": r[1],
                "created_ms": r[2],
                "post_score": r[3],
                "comment_score": r[4],
                "fetch_error": r[5],
            }

        snap_agg = {}
        for r in self.conn.execute(
            """
            SELECT post_id,
                   MAX(score) AS peak_score,
                   MAX(score_up) AS peak_up,
                   MAX(score_down) AS peak_down,
                   MAX(comments) AS peak_comments,
                   MAX(CASE WHEN is_stickied = 1 THEN 1 ELSE 0 END) AS is_stickied,
                   MIN(CASE WHEN is_stickied = 1 THEN observed_ms END) AS first_sticky_ms,
                   MAX(CASE WHEN is_stickied = 1 THEN observed_ms END) AS last_sticky_ms,
                   SUM(CASE WHEN is_stickied = 1 THEN 1 ELSE 0 END) AS sticky_obs
            FROM post_snapshots
            GROUP BY post_id
            """
        ):
            snap_agg[r[0]] = r[1:]

        weeks_set: set[str] = set()
        days_set: set[str] = set()

        for r in self.conn.execute(
            """
            SELECT id, uuid, author, title, domain, link, post_flair_text, created_ms,
                   COALESCE(is_removed, 0), COALESCE(is_deleted, 0),
                   COALESCE(is_moderator, 0), COALESCE(is_admin, 0), COALESCE(pro_tier, 0)
            FROM posts
            WHERE created_ms IS NOT NULL AND created_ms > 0
            """
        ):
            pid = r[0]
            sa = snap_agg.get(pid)
            peak_score = (sa[0] or 0) if sa else 0
            peak_up = sa[1] if sa else None
            peak_down = sa[2] if sa else None
            peak_comments = (sa[3] or 0) if sa else 0
            is_stickied = bool(sa[4]) if sa else False
            first_sticky_ms = sa[5] if sa else None
            last_sticky_ms = sa[6] if sa else None
            sticky_obs = (sa[7] or 0) if sa else 0
            eff_sticky = is_stickied or (peak_score >= SCORE_STICKY_THRESHOLD)
            day = _day_str(r[7])
            week = _week_str(r[7])
            month = day[:7]
            days_set.add(day)
            weeks_set.add(week)

            link = r[5] or ""
            domain = (r[4] or "").strip()
            x_handle = extract_x_handle(link)
            is_silent_boost = peak_score >= 150 and peak_comments <= 3

            self.posts[pid] = {
                "id": pid,
                "uuid": r[1] or "",
                "author": r[2] or "[unknown]",
                "title": r[3] or "",
                "domain": domain,
                "link": link,
                "x_handle": x_handle,
                "flair": r[6] or "",
                "created_ms": r[7],
                "day": day,
                "week": week,
                "month": month,
                "is_removed": bool(r[8]),
                "is_deleted": bool(r[9]),
                "is_moderator": bool(r[10]),
                "is_admin": bool(r[11]),
                "pro_tier": int(r[12] or 0),
                "peak_score": peak_score,
                "peak_up": peak_up,
                "peak_down": peak_down,
                "peak_comments": peak_comments,
                "is_stickied": is_stickied,
                "eff_sticky": eff_sticky,
                "first_sticky_ms": first_sticky_ms,
                "last_sticky_ms": last_sticky_ms,
                "sticky_obs": sticky_obs,
                "eng_ratio": round(peak_score / max(1, peak_comments), 1),
                "is_silent_boost": is_silent_boost,
                "flat_jump_score": 0,
                "flat_jump_cmts": 0,
                "flat_jump_dt_min": 0,
            }
            if is_silent_boost:
                self.flagged_post_ids_by_month[month].add(pid)

        self.all_weeks = sorted(weeks_set)
        all_days_sorted = sorted(days_set)
        self.dataset_start_day = all_days_sorted[0]
        self.dataset_end_day = all_days_sorted[-1]

        day_reg_scores: dict[str, list[int]] = defaultdict(list)
        for p in self.posts.values():
            if not p["is_stickied"]:
                day_reg_scores[p["day"]].append(p["peak_score"])

        for day, scores in day_reg_scores.items():
            scores.sort(reverse=True)
            k = max(1, len(scores) // 10)
            self.day_hireg_median[day] = _median(scores[:k]) or 1.0

        for p in self.posts.values():
            hr = self.day_hireg_median.get(p["day"], 1.0)
            p["lift"] = round(p["peak_score"] / max(1.0, hr), 2) if p["is_stickied"] else None

    # ------------------------------------------------------------------
    # Stage 2: API privileges, co-sticky & flat-discussion score jumps
    # ------------------------------------------------------------------
    def compute_privileges_and_jumps(self) -> None:
        print("  [2/6] Computing authoritative mod flags, co-stickies & flat-discussion vote jumps...")
        # Strictly trust KNOWN_MODERATORS for 'mod' — never let stray API is_moderator flags mislabel users.
        for p in self.posts.values():
            a = p["author"]
            if p["pro_tier"] > 0:
                self.api_pros.add(a)

        for r in self.conn.execute(
            """
            SELECT DISTINCT author, pro_tier
            FROM comments
            WHERE pro_tier > 0
            """
        ):
            a = r[0]
            if a and r[1] and r[1] > 0:
                self.api_pros.add(a)

        for r in self.conn.execute(
            """
            SELECT p.author, MAX(cnt) FROM (
                SELECT ps.observed_ms, p.author, COUNT(DISTINCT ps.post_id) AS cnt
                FROM post_snapshots ps
                JOIN posts p ON p.id = ps.post_id
                WHERE ps.is_stickied = 1
                GROUP BY ps.observed_ms, p.author
                HAVING cnt >= 2
            ) p
            GROUP BY p.author
            """
        ):
            self.costicky_max[r[0]] = int(r[1])

        sticky_ids = {pid for pid, p in self.posts.items() if p["is_stickied"]}
        cur_pid = None
        prev_obs = prev_score = prev_cmts = prev_st = None
        traj: list[tuple] = []

        for pid, obs, score, cmts, is_st in self.conn.execute(
            """
            SELECT post_id, observed_ms, score, comments, is_stickied
            FROM post_snapshots
            ORDER BY post_id, observed_ms
            """
        ):
            p = self.posts.get(pid)
            if p is None:
                continue
            score = score or 0
            cmts = cmts or 0
            is_st = 1 if is_st else 0
            if pid != cur_pid:
                if cur_pid is not None and cur_pid in sticky_ids and traj:
                    self.post_snaps_by_id[cur_pid] = traj
                cur_pid = pid
                prev_obs, prev_score, prev_cmts, prev_st = obs, score, cmts, is_st
                traj = [(obs, score, cmts, is_st)] if pid in sticky_ids else []
                continue

            ds = score - prev_score
            dc = cmts - prev_cmts
            dt_min = (obs - prev_obs) / 60_000.0
            if (
                not p["is_stickied"]
                and 1.0 <= dt_min <= 90.0
                and ds >= 80
                and dc <= 3
                and ds > p["flat_jump_score"]
            ):
                p["flat_jump_score"] = ds
                p["flat_jump_cmts"] = max(0, dc)
                p["flat_jump_dt_min"] = int(round(dt_min))
                self.flagged_post_ids_by_month[p["month"]].add(pid)

            if pid in sticky_ids and (score != prev_score or cmts != prev_cmts or is_st != prev_st):
                traj.append((obs, score, cmts, is_st))
            prev_obs, prev_score, prev_cmts, prev_st = obs, score, cmts, is_st

        if cur_pid is not None and cur_pid in sticky_ids and traj:
            self.post_snaps_by_id[cur_pid] = traj

    # ------------------------------------------------------------------
    # Stage 3: Single-pass comment scan (top comments, boilerplate, ban tail, vitality)
    # ------------------------------------------------------------------
    def scan_comments_and_spikes(self) -> dict[str, Any]:
        print("  [3/6] Scanning comments (vitality, top comments per user, ban tails, boilerplate)...")
        a_cmts: Counter[str] = Counter()
        a_karma: Counter[str] = Counter()
        a_threads: dict[str, set[int]] = defaultdict(set)
        a_days: dict[str, set[str]] = defaultdict(set)
        a_weeks: dict[str, Counter[str]] = defaultdict(Counter)
        a_hours: dict[str, list[int]] = defaultdict(lambda: [0] * 24)
        a_removed: Counter[str] = Counter()
        a_nuked: Counter[str] = Counter()
        a_mod_rem: Counter[str] = Counter()
        a_filter_rem: Counter[str] = Counter()
        a_fast_first: Counter[str] = Counter()
        a_sticky_sniper: Counter[str] = Counter()  # <120s comment on a sticky!
        a_mod_sticky_cmts: Counter[str] = Counter()
        a_mod_first_cmts: Counter[str] = Counter()
        a_first_day: dict[str, str] = {}
        a_last_day: dict[str, str] = {}

        # Per-month top 80 most upvoted comments (merged into ~600 date-filterable global top comments)
        month_top_cmts: dict[str, list[tuple]] = defaultdict(list)
        # Per-author top 10 upvoted comments min-heap: [(score, created_ms, cid, pid, raw_text)]
        a_top_cmts: dict[str, list[tuple]] = defaultdict(list)
        # Per-author last 10 comments max-timestamp heap: [(created_ms, is_rem, is_del, rem_src)]
        a_tail_cmts: dict[str, list[tuple]] = defaultdict(list)
        # Boilerplate / copy-paste tracker
        a_long_cmts: Counter[str] = Counter()
        a_text_hashes: dict[str, Counter[int]] = defaultdict(Counter)
        a_repeat_sample: dict[str, tuple[int, str]] = {}

        # Mod partner interaction trackers (bidirectional replies + thread comments)
        mod_replies_to_user: dict[str, Counter[str]] = defaultdict(Counter)
        user_replies_to_mod: dict[str, Counter[str]] = defaultdict(Counter)
        mod_on_author_threads: dict[str, Counter[str]] = defaultdict(Counter)
        cmt_author_all: dict[int, str] = {}
        mod_replies_raw: list[tuple[str, int]] = []

        # Per-day top 25 most upvoted comments min-heap: [(score, created_ms, cid, pid, author, raw_text)]
        day_top_cmts: dict[str, list[tuple]] = defaultdict(list)

        # Weekly + Daily narrative term frequency + per-topic top authors + per-author topic obsession
        term_weekly: dict[str, Counter[str]] = defaultdict(Counter)
        term_daily: dict[str, Counter[str]] = defaultdict(Counter)
        term_authors: dict[str, Counter[str]] = defaultdict(Counter)
        author_topics: dict[str, Counter[str]] = defaultdict(Counter)
        a_cmt_len_sum: Counter[str] = Counter()
        a_cmt_len_cnt: Counter[str] = Counter()
        week_text_items: Counter[str] = Counter()
        day_text_items: Counter[str] = Counter()

        first_cmt: dict[int, tuple[int, str]] = {}
        sticky_cmt_author: dict[int, tuple[str, int]] = {}
        sticky_replies: list[tuple[str, int, str]] = []

        day_cmts: Counter[str] = Counter()
        day_cmt_score_sum: Counter[str] = Counter()
        day_cmt_authors: dict[str, set[str]] = defaultdict(set)
        day_hours: dict[str, list[int]] = defaultdict(lambda: [0] * 24)
        day_rem_hours: dict[str, list[int]] = defaultdict(lambda: [0] * 24)
        a_rem_samples: dict[str, list[tuple]] = defaultdict(list)  # last 12 removed comments per user (min-heap by cms)
        day_removals: Counter[str] = Counter()
        day_nukes: Counter[str] = Counter()
        day_mod_removals: Counter[str] = Counter()
        day_notable_removals: dict[str, list[dict]] = defaultdict(list)
        day_author_cmts: dict[str, Counter[str]] = defaultdict(Counter)

        week_cmts: Counter[str] = Counter()
        week_cmt_score_sum: Counter[str] = Counter()
        week_cmt_authors: dict[str, set[str]] = defaultdict(set)
        week_removals: Counter[str] = Counter()
        week_nukes: Counter[str] = Counter()

        month_removal_sources: dict[str, Counter[str]] = defaultdict(Counter)
        month_removal_sticky: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0, 0])
        month_age_cohorts_sticky: dict[str, Counter[str]] = defaultdict(Counter)
        month_age_cohorts_reg: dict[str, Counter[str]] = defaultdict(Counter)
        month_rem_by_age: dict[str, dict[str, list[int]]] = defaultdict(
            lambda: defaultdict(lambda: [0, 0])
        )
        month_mod_cmts_on_sticky: dict[str, Counter[str]] = defaultdict(Counter)
        month_sticky_has_mod: dict[str, set[int]] = defaultdict(set)

        post_authors_set: set[str] = set()
        for p in self.posts.values():
            a = p["author"]
            if a and a != "[unknown]":
                post_authors_set.add(a)
            d = p["day"]
            wk = p["week"]
            a_hours[a][_utc_hour(p["created_ms"])] += 1
            a_days[a].add(d)
            a_weeks[a][wk] += 1
            if a not in a_first_day or d < a_first_day[a]:
                a_first_day[a] = d
            if a not in a_last_day or d > a_last_day[a]:
                a_last_day[a] = d
            # Scan post title for narrative terms
            title = p["title"]
            if title:
                week_text_items[wk] += 1
                day_text_items[d] += 1
                _scan_narrative_text(title, wk, d, term_weekly, term_daily, a, term_authors, None)

        for r in self.conn.execute(
            """
            SELECT id, post_id, author, score, created_ms,
                   comment_parent_id, COALESCE(is_removed, 0), COALESCE(is_deleted, 0),
                   removal_source, raw_content
            FROM comments
            WHERE created_ms IS NOT NULL AND created_ms > 0
            """
        ):
            cid, pid, author, score, cms, parent_id, is_rem, is_del, rem_src, raw_text = r
            author = author or "[unknown]"
            score = score or 0
            p = self.posts.get(pid)
            day = _day_str(cms)
            week = _week_str(cms)
            month = day[:7]
            hr = _utc_hour(cms)

            day_cmts[day] += 1
            day_cmt_score_sum[day] += score
            if author != "[unknown]":
                day_cmt_authors[day].add(author)
                week_cmt_authors[week].add(author)
            day_hours[day][hr] += 1
            day_author_cmts[day][author] += 1

            week_cmts[week] += 1
            week_cmt_score_sum[week] += score

            a_cmts[author] += 1
            a_karma[author] += score
            a_threads[author].add(pid)
            a_days[author].add(day)
            a_weeks[author][week] += 1
            a_hours[author][hr] += 1
            if author not in a_first_day or day < a_first_day[author]:
                a_first_day[author] = day
            if author not in a_last_day or day > a_last_day[author]:
                a_last_day[author] = day

            # Maintain top-10 upvoted non-empty comments per author + narrative & length scan
            if raw_text and not is_rem:
                week_text_items[week] += 1
                day_text_items[day] += 1
                a_cmt_len_sum[author] += len(raw_text)
                a_cmt_len_cnt[author] += 1
                _scan_narrative_text(raw_text, week, day, term_weekly, term_daily, author, term_authors, author_topics)

                th = a_top_cmts[author]
                item = (score, cms, cid, pid, raw_text)
                if len(th) < 10:
                    heapq.heappush(th, item)
                elif score > th[0][0]:
                    heapq.heapreplace(th, item)

                # Track per-month top 80 most upvoted comments (guarantees rich coverage for any date span)
                if score >= 25:
                    mh = month_top_cmts[month]
                    g_item = (score, cms, cid, pid, author, raw_text)
                    if len(mh) < 80:
                        heapq.heappush(mh, g_item)
                    elif score > mh[0][0]:
                        heapq.heapreplace(mh, g_item)

                # Track per-day top 25 most upvoted comments
                if score >= 3:
                    dh = day_top_cmts[day]
                    d_item = (score, cms, cid, pid, author, raw_text)
                    if len(dh) < 25:
                        heapq.heappush(dh, d_item)
                    elif score > dh[0][0]:
                        heapq.heapreplace(dh, d_item)

                # Boilerplate detection on comments >= 28 chars
                if len(raw_text) >= 28:
                    a_long_cmts[author] += 1
                    norm = " ".join(raw_text[:90].lower().split())
                    h_val = hash(norm)
                    cnt_h = a_text_hashes[author][h_val] + 1
                    a_text_hashes[author][h_val] = cnt_h
                    prev_rep = a_repeat_sample.get(author)
                    if cnt_h >= 4 and (prev_rep is None or cnt_h > prev_rep[0]):
                        a_repeat_sample[author] = (cnt_h, _trunc(raw_text, 160))

            # Maintain last-10 comments tail per author (includes is_deleted & removal_source!)
            tail = a_tail_cmts[author]
            t_item = (cms, int(bool(is_rem)), int(bool(is_del)), rem_src or "")
            if len(tail) < 10:
                heapq.heappush(tail, t_item)
            elif cms > tail[0][0]:
                heapq.heapreplace(tail, t_item)

            # Track mod interactions for partner analysis
            cmt_author_all[cid] = author
            if author in self.api_mods and p and p["author"] != author and p["author"] != "[unknown]":
                mod_on_author_threads[author][p["author"]] += 1
            if parent_id and parent_id > 0:
                mod_replies_raw.append((author, parent_id))

            is_sticky_post = p["is_stickied"] if p else False

            prev_fc = first_cmt.get(pid)
            if prev_fc is None or cms < prev_fc[0]:
                first_cmt[pid] = (cms, author)

            if p and author != p["author"]:
                dt_post_ms = cms - p["created_ms"]
                if 0 <= dt_post_ms <= 60_000:
                    a_fast_first[author] += 1
                if is_sticky_post and 0 <= dt_post_ms <= 120_000:
                    a_sticky_sniper[author] += 1

            if is_sticky_post and author in self.api_mods:
                a_mod_sticky_cmts[author] += 1
                month_mod_cmts_on_sticky[month][author] += 1
                month_sticky_has_mod[month].add(pid)

            if is_sticky_post:
                sticky_cmt_author[cid] = (author, pid)
                if parent_id and parent_id > 0:
                    sticky_replies.append((author, parent_id, month))

            ms_arr = month_removal_sticky[month]
            if is_sticky_post:
                ms_arr[0] += 1
                if is_rem:
                    ms_arr[1] += 1
            else:
                ms_arr[2] += 1
                if is_rem:
                    ms_arr[3] += 1

            u = self.users.get(author)
            age_d = ((cms - u["created_ms"]) / 86_400_000.0) if (u and u["created_ms"]) else None
            cohort = _age_cohort(age_d)
            if cohort != "unknown":
                if is_sticky_post:
                    month_age_cohorts_sticky[month][cohort] += 1
                else:
                    month_age_cohorts_reg[month][cohort] += 1
                month_rem_by_age[month][cohort][0] += 1
                if is_rem:
                    month_rem_by_age[month][cohort][1] += 1

            if is_rem:
                a_removed[author] += 1
                day_removals[day] += 1
                day_rem_hours[day][hr] += 1
                week_removals[week] += 1
                src_label = rem_src or "unknown"
                month_removal_sources[month][src_label] += 1
                low_src = src_label.lower()
                if "nuke" in low_src:
                    a_nuked[author] += 1
                    day_nukes[day] += 1
                    week_nukes[week] += 1
                elif "moderator" in low_src:
                    a_mod_rem[author] += 1
                    day_mod_removals[day] += 1
                elif "filter" in low_src or "spam" in low_src:
                    a_filter_rem[author] += 1

                # Keep up to 12 most recent removed/nuked comments per author for instant sharded User Drawer history
                rh = a_rem_samples[author]
                r_item = (cms, cid, pid, src_label, score, _trunc(raw_text, 220) if raw_text else "")
                if len(rh) < 12:
                    heapq.heappush(rh, r_item)
                elif cms > rh[0][0]:
                    heapq.heapreplace(rh, r_item)

                if src_label in ("moderator", "nuke", "moderatorPending", "nukePending"):
                    lst = day_notable_removals[day]
                    if len(lst) < 40:
                        lst.append(
                            {
                                "id": cid,
                                "post_id": pid,
                                "post_uuid": p["uuid"] if p else "",
                                "post_title": _trunc(p["title"], 90) if p else "",
                                "author": author,
                                "source": src_label,
                                "score": score,
                                "created_ms": cms,
                                "is_sticky_post": is_sticky_post,
                                "snippet": _trunc(raw_text, 220) if raw_text else "",
                            }
                        )

        cmt_authors_set = {a for a in a_cmts.keys() if a != "[unknown]"}
        self.unique_post_authors_total = len(post_authors_set)
        self.unique_cmt_authors_total = len(cmt_authors_set)
        self.unique_all_authors_total = len(post_authors_set | cmt_authors_set)

        month_ttfc_sticky: dict[str, list[float]] = defaultdict(list)
        month_ttfc_reg: dict[str, list[float]] = defaultdict(list)
        month_mod_first: dict[str, Counter[str]] = defaultdict(Counter)
        for pid, (fc_ms, fc_author) in first_cmt.items():
            p = self.posts.get(pid)
            if not p:
                continue
            dt_s = max(0.0, (fc_ms - p["created_ms"]) / 1000.0)
            if p["is_stickied"]:
                month_ttfc_sticky[p["month"]].append(dt_s)
                if fc_author in self.api_mods:
                    a_mod_first_cmts[fc_author] += 1
                    month_mod_first[p["month"]][fc_author] += 1
            else:
                month_ttfc_reg[p["month"]].append(dt_s)

        # Resolve bidirectional mod reply partners (mod->user vs user->mod)
        for replier, parent_id in mod_replies_raw:
            parent_a = cmt_author_all.get(parent_id)
            if not parent_a or parent_a == replier or replier == "[unknown]" or parent_a == "[unknown]":
                continue
            if replier in self.api_mods and parent_a not in self.api_mods:
                mod_replies_to_user[replier][parent_a] += 1
            elif parent_a in self.api_mods and replier not in self.api_mods:
                user_replies_to_mod[parent_a][replier] += 1
        cmt_author_all.clear()
        mod_replies_raw.clear()

        month_cliques: dict[str, Counter[tuple[str, str]]] = defaultdict(Counter)
        global_cliques: Counter[tuple[str, str]] = Counter()
        clique_dir: Counter[tuple[str, str]] = Counter()
        clique_threads: dict[tuple[str, str], set[int]] = defaultdict(set)
        a_sticky_replies_total: Counter[str] = Counter()
        for replier, parent_id, month in sticky_replies:
            parent_info = sticky_cmt_author.get(parent_id)
            if not parent_info:
                continue
            target, pid_st = parent_info
            if target == replier or replier == "[unknown]" or target == "[unknown]":
                continue
            pair = (replier, target) if replier < target else (target, replier)
            month_cliques[month][pair] += 1
            global_cliques[pair] += 1
            clique_dir[(replier, target)] += 1
            clique_threads[pair].add(pid_st)
            a_sticky_replies_total[replier] += 1
            a_sticky_replies_total[target] += 1

        # Stage 4: Fast comment vote-bombs (<=75m)
        print("  [4/6] Detecting fast comment vote-bombs (<=75m window)...")
        a_spikes: Counter[str] = Counter()
        day_spikes: dict[str, list[dict]] = defaultdict(list)

        spike_rows = self.conn.execute(
            """
            WITH cs AS (
                SELECT comment_id, observed_ms, score,
                       LAG(observed_ms) OVER (PARTITION BY comment_id ORDER BY observed_ms) AS prev_ms,
                       LAG(score)       OVER (PARTITION BY comment_id ORDER BY observed_ms) AS prev_score
                FROM comment_snapshots
            )
            SELECT cs.comment_id, c.post_id, c.author, cs.prev_ms, cs.observed_ms,
                   cs.prev_score, cs.score,
                   (cs.score - cs.prev_score) AS delta_score,
                   c.raw_content
            FROM cs
            JOIN comments c ON c.id = cs.comment_id
            WHERE cs.prev_score IS NOT NULL
              AND (cs.observed_ms - cs.prev_ms) > 0
              AND (cs.observed_ms - cs.prev_ms) <= ?
              AND (cs.score - cs.prev_score) >= ?
            ORDER BY (cs.score - cs.prev_score) * 3600000.0 / (cs.observed_ms - cs.prev_ms) DESC
            """,
            (FAST_CSPIKE_MAX_MS, FAST_CSPIKE_MIN_DELTA),
        ).fetchall()

        for r in spike_rows:
            cid, pid, author, t0, t1, s0, s1, ds, text = r
            author = author or "[unknown]"
            p = self.posts.get(pid)
            day = _day_str(t1)
            dt_min = max(1, int(round((t1 - t0) / 60_000.0)))
            vel_hr = round(ds * 60.0 / dt_min, 1)
            vel_mult = round(vel_hr / 3.5, 1)
            a_spikes[author] += 1
            rec = {
                "comment_id": cid,
                "post_id": pid,
                "post_uuid": p["uuid"] if p else "",
                "post_title": _trunc(p["title"], 90) if p else "",
                "is_sticky_post": bool(p["is_stickied"]) if p else False,
                "thread_comments": p["peak_comments"] if p else 0,
                "post_score": p["peak_score"] if p else 0,
                "author": author,
                "day": day,
                "month": day[:7],
                "t0_ms": t0,
                "t1_ms": t1,
                "dt_min": dt_min,
                "vel_hr": vel_hr,
                "vel_mult": vel_mult,
                "score_before": s0,
                "score_after": s1,
                "delta_score": ds,
                "snippet": _trunc(text, 200),
            }
            self.comment_spikes.append(rec)
            if len(day_spikes[day]) < 25:
                day_spikes[day].append(rec)
            if p:
                self.flagged_post_ids_by_month[p["month"]].add(pid)

        # Fetch upvote-over-time curves for the top 250 fast comment vote-bombs
        top_spike_cids = list({sp["comment_id"] for sp in self.comment_spikes[:250]})
        if top_spike_cids:
            qmarks = ",".join("?" for _ in top_spike_cids)
            snap_map: dict[int, list[tuple[int, int]]] = defaultdict(list)
            for cid_s, oms_s, sc_s in self.conn.execute(
                f"SELECT comment_id, observed_ms, score FROM comment_snapshots WHERE comment_id IN ({qmarks}) ORDER BY comment_id, observed_ms",
                top_spike_cids,
            ):
                snap_map[cid_s].append((oms_s, sc_s))
            for sp in self.comment_spikes[:250]:
                pts = snap_map.get(sp["comment_id"])
                if pts and len(pts) >= 2:
                    t_base = pts[0][0]
                    # Downsample to at most 18 points preserving endpoints and jump
                    if len(pts) > 18:
                        step = (len(pts) - 1) / 17.0
                        pts = [pts[int(round(i * step))] for i in range(18)]
                    sp["curve"] = [[int(round((oms - t_base) / 60_000.0)), sc] for oms, sc in pts]

        return {
            "a_cmts": a_cmts,
            "a_karma": a_karma,
            "a_threads": a_threads,
            "a_days": a_days,
            "a_weeks": a_weeks,
            "a_hours": a_hours,
            "a_removed": a_removed,
            "a_nuked": a_nuked,
            "a_mod_rem": a_mod_rem,
            "a_filter_rem": a_filter_rem,
            "a_fast_first": a_fast_first,
            "a_sticky_sniper": a_sticky_sniper,
            "a_mod_sticky_cmts": a_mod_sticky_cmts,
            "a_mod_first_cmts": a_mod_first_cmts,
            "a_spikes": a_spikes,
            "a_first_day": a_first_day,
            "a_last_day": a_last_day,
            "a_top_cmts": a_top_cmts,
            "a_tail_cmts": a_tail_cmts,
            "a_long_cmts": a_long_cmts,
            "a_text_hashes": a_text_hashes,
            "a_repeat_sample": a_repeat_sample,
            "day_cmts": day_cmts,
            "day_cmt_score_sum": day_cmt_score_sum,
            "day_cmt_authors": day_cmt_authors,
            "day_hours": day_hours,
            "day_rem_hours": day_rem_hours,
            "a_rem_samples": a_rem_samples,
            "clique_dir": clique_dir,
            "clique_threads": clique_threads,
            "a_sticky_replies_total": a_sticky_replies_total,
            "day_removals": day_removals,
            "day_nukes": day_nukes,
            "day_mod_removals": day_mod_removals,
            "day_notable_removals": day_notable_removals,
            "day_author_cmts": day_author_cmts,
            "day_spikes": day_spikes,
            "week_cmts": week_cmts,
            "week_cmt_score_sum": week_cmt_score_sum,
            "week_cmt_authors": week_cmt_authors,
            "week_removals": week_removals,
            "week_nukes": week_nukes,
            "month_removal_sources": month_removal_sources,
            "month_removal_sticky": month_removal_sticky,
            "month_age_cohorts_sticky": month_age_cohorts_sticky,
            "month_age_cohorts_reg": month_age_cohorts_reg,
            "month_rem_by_age": month_rem_by_age,
            "month_mod_cmts_on_sticky": month_mod_cmts_on_sticky,
            "month_sticky_has_mod": month_sticky_has_mod,
            "month_ttfc_sticky": month_ttfc_sticky,
            "month_ttfc_reg": month_ttfc_reg,
            "month_mod_first": month_mod_first,
            "month_cliques": month_cliques,
            "global_cliques": global_cliques,
            "mod_on_author_threads": mod_on_author_threads,
            "mod_replies_to_user": mod_replies_to_user,
            "user_replies_to_mod": user_replies_to_mod,
            "day_top_cmts": day_top_cmts,
            "term_weekly": term_weekly,
            "term_daily": term_daily,
            "term_authors": term_authors,
            "author_topics": author_topics,
            "a_cmt_len_sum": a_cmt_len_sum,
            "a_cmt_len_cnt": a_cmt_len_cnt,
            "week_text_items": week_text_items,
            "day_text_items": day_text_items,
            "global_top_cmts": [item for mh in month_top_cmts.values() for item in mh],
        }

    # ------------------------------------------------------------------
    # Stage 5: Nuanced Author Profiling & Top-Comment Bucket Generation
    # ------------------------------------------------------------------
    def build_author_profiles(self, cdata: dict[str, Any]) -> list[dict[str, Any]]:
        print("  [5/6] Scoring nuanced author profiles (bot, shill, troll, modpet, shadow, power) & top comments...")
        a_posts: Counter[str] = Counter()
        a_stickies: Counter[str] = Counter()
        a_removed_posts: Counter[str] = Counter()
        a_sticky_scores: dict[str, list[int]] = defaultdict(list)
        a_nonsticky_scores: dict[str, list[int]] = defaultdict(list)
        a_lifts: dict[str, list[float]] = defaultdict(list)
        a_silent_boosts: Counter[str] = Counter()
        a_flat_jumps: Counter[str] = Counter()
        a_domains: dict[str, Counter[str]] = defaultdict(Counter)
        a_x_handles: dict[str, Counter[str]] = defaultdict(Counter)
        a_top_posts: dict[str, list[tuple]] = defaultdict(list)

        for p in self.posts.values():
            a = p["author"]
            a_posts[a] += 1
            if p["is_removed"]:
                a_removed_posts[a] += 1
            if p["domain"]:
                a_domains[a][p["domain"]] += 1
            if p["x_handle"]:
                a_x_handles[a][p["x_handle"]] += 1
            if p["is_stickied"]:
                a_stickies[a] += 1
                a_sticky_scores[a].append(p["peak_score"])
                if p["lift"] is not None:
                    a_lifts[a].append(p["lift"])
            else:
                a_nonsticky_scores[a].append(p["peak_score"])
            if p["is_silent_boost"]:
                a_silent_boosts[a] += 1
            if p["flat_jump_score"] >= 80:
                a_flat_jumps[a] += 1

            # Keep top 8 posts per author
            tp = a_top_posts[a]
            p_item = (p["peak_score"], p["created_ms"], p["id"])
            if len(tp) < 8:
                heapq.heappush(tp, p_item)
            elif p["peak_score"] > tp[0][0]:
                heapq.heapreplace(tp, p_item)

        a_cmts = cdata["a_cmts"]
        a_karma = cdata["a_karma"]
        a_threads = cdata["a_threads"]
        a_days = cdata["a_days"]
        a_weeks = cdata["a_weeks"]
        a_hours = cdata["a_hours"]
        a_removed = cdata["a_removed"]
        a_nuked = cdata["a_nuked"]
        a_mod_rem = cdata["a_mod_rem"]
        a_filter_rem = cdata["a_filter_rem"]
        a_fast_first = cdata["a_fast_first"]
        a_sticky_sniper = cdata["a_sticky_sniper"]
        a_spikes = cdata["a_spikes"]
        a_mod_sticky = cdata["a_mod_sticky_cmts"]
        a_mod_first = cdata["a_mod_first_cmts"]
        a_first_day = cdata["a_first_day"]
        a_last_day = cdata["a_last_day"]
        a_top_cmts = cdata["a_top_cmts"]
        a_tail_cmts = cdata["a_tail_cmts"]
        a_long_cmts = cdata["a_long_cmts"]
        a_text_hashes = cdata["a_text_hashes"]
        a_repeat_sample = cdata["a_repeat_sample"]

        # Clique partner count per author
        clique_degree: Counter[str] = Counter()
        for (u1, u2), cnt in cdata["global_cliques"].items():
            if cnt >= 15:
                clique_degree[u1] += cnt
                clique_degree[u2] += cnt

        all_authors = set(a_posts.keys()) | set(a_cmts.keys()) | self.api_mods
        profiles: list[dict[str, Any]] = []

        for a in all_authors:
            if not a or a == "[unknown]":
                continue
            posts_n = a_posts[a]
            cmts_n = a_cmts[a]
            stickies_n = a_stickies[a]
            total_actions = posts_n + cmts_n

            if (
                posts_n < 4
                and cmts_n < 25
                and stickies_n == 0
                and a not in self.api_mods
                and a not in self.api_admins
                and a not in self.api_pros
                and a_removed[a] < 5
                and a_spikes[a] == 0
            ):
                continue

            active_days = max(1, len(a_days[a]))
            cmts_per_day = round(cmts_n / active_days, 1)
            actions_per_day = round(total_actions / active_days, 1)
            first_day = a_first_day.get(a, self.dataset_start_day)
            last_day = a_last_day.get(a, self.dataset_end_day)
            lifespan_days = max(1, _days_between(first_day, last_day) + 1)
            gone_days = max(0, _days_between(last_day, self.dataset_end_day))
            appeared_after_start = _days_between(self.dataset_start_day, first_day) >= 10

            hrs = a_hours[a]
            entropy = round(_shannon_entropy_norm(hrs), 3)
            thresh = max(1, int(total_actions * 0.01))
            active_hrs = sum(1 for c in hrs if c >= thresh)
            low_thresh = max(0, int(total_actions * 0.008))
            ring = [1 if c <= low_thresh else 0 for c in hrs] * 2
            max_sleep_gap = 0
            cur_gap = 0
            for v in ring:
                if v:
                    cur_gap += 1
                    if cur_gap > max_sleep_gap:
                        max_sleep_gap = cur_gap
                else:
                    cur_gap = 0
            max_sleep_gap = min(24, max_sleep_gap)

            fast_n = a_fast_first[a]
            fast_rate = round(100.0 * fast_n / max(1, cmts_n), 1)
            sniper_n = a_sticky_sniper[a]
            rem_n = a_removed[a]
            nuke_n = a_nuked[a]
            rem_rate = round(100.0 * rem_n / max(1, cmts_n), 1)
            sticky_pct = round(100.0 * stickies_n / max(1, posts_n), 1)
            avg_s_score = round(sum(a_sticky_scores[a]) / len(a_sticky_scores[a]), 1) if a_sticky_scores[a] else None
            avg_ns_score = round(sum(a_nonsticky_scores[a]) / len(a_nonsticky_scores[a]), 1) if a_nonsticky_scores[a] else None
            lift_med = round(_median(a_lifts[a]), 2) if len(a_lifts[a]) >= 3 else None
            costicky = self.costicky_max.get(a, 0)
            u = self.users.get(a, {})
            joined = u.get("joined")
            is_young_account = bool(
                joined and any(joined.endswith(sfx) for sfx in ("d", "M", "mo", "w", "h"))
            )

            # Copy-paste / boilerplate ratio
            long_n = a_long_cmts[a]
            uniq_long = len(a_text_hashes[a])
            dup_pct = round(100.0 * (1.0 - uniq_long / long_n), 1) if long_n >= 30 else 0.0
            rep_sample = a_repeat_sample.get(a)

            # End-of-life status classification (Banned/Wiped vs Auto-Muzzled vs Silent Walkaway vs Active)
            # Checks nuke, moderator removal, AND deleted/wiped comment tails (catches accounts like DrumOctopus!)
            tail = sorted(a_tail_cmts[a], key=lambda x: x[0], reverse=True)
            tail_nuke_mod = sum(
                1 for _, ir, idel, src in tail if ir and ("nuke" in src.lower() or "moderator" in src.lower())
            )
            tail_deleted = sum(
                1 for _, ir, idel, src in tail if idel or src.lower() == "deleted"
            )
            tail_filter = sum(
                1 for _, ir, idel, src in tail if ir and ("filter" in src.lower() or "spam" in src.lower())
            )

            if gone_days < 10:
                end_state = "active"
            elif (
                tail_nuke_mod >= 3
                or tail_deleted >= 4
                or (nuke_n >= 10 and rem_rate >= 12.0)
                or (rem_n >= 40 and a_mod_rem[a] >= 2)
                or a_removed_posts[a] >= max(3, int(posts_n * 0.5))
            ):
                end_state = "banned"
            elif tail_filter >= 4 or (a_filter_rem[a] >= 15 and rem_rate >= 20.0):
                end_state = "muzzled"
            else:
                end_state = "silent"

            # Shill / Single-Source OR Topic-Obsession Detector
            # 1) Domain / @X-handle pusher, OR
            # 2) Topic monomaniac (brings up the same specific topic across >=18% of all their comments regardless of thread!)
            shill_score = 0
            shill_target = ""
            shill_reasons: list[str] = []
            if posts_n >= 18:
                ext_doms = [(d, c) for d, c in a_domains[a].items() if d.lower() not in GENERIC_HOST_DOMAINS]
                if ext_doms:
                    ext_doms.sort(key=lambda x: x[1], reverse=True)
                    top_d, top_dc = ext_doms[0]
                    d_share = top_dc / posts_n
                    if top_dc >= 20 and d_share >= 0.35:
                        shill_score = max(shill_score, min(100, int(d_share * 75 + min(25, top_dc / 18))))
                        shill_target = top_d
                        shill_reasons.append(f"{top_dc}/{posts_n} posts ({int(round(d_share*100))}%) → {top_d}")

                if a_x_handles[a]:
                    top_xh, top_xc = a_x_handles[a].most_common(1)[0]
                    xh_share = top_xc / posts_n
                    if top_xc >= 18 and xh_share >= 0.32:
                        sc_x = min(100, int(xh_share * 80 + min(20, top_xc / 15)))
                        if sc_x > shill_score:
                            shill_score = sc_x
                            shill_target = f"@{top_xh}"
                        shill_reasons.append(f"{top_xc}/{posts_n} posts ({int(round(xh_share*100))}%) → @{top_xh}")

                if shill_score >= 30 and cmts_n <= posts_n * 0.30:
                    shill_score = min(100, shill_score + 15)
                    shill_reasons.append(f"minimal discussion ({cmts_n} cmts vs {posts_n} posts)")

            # Topic-obsessed shill & catchphrase troll check (relative lift over corpus baseline!)
            # Specific topics: >=20 hits, >=10% of comments, AND >=10x site-wide baseline rate (catches 'civil war' / 'Israel' / 'Russia' shills)
            # Generic topics (Trump/GEOTUS, MAGA, Democrats): >=50 hits AND >=55% of comments (catches obsessive catchphrase trolls like 94% 'geotus')
            is_catchphrase_troll = False
            a_top_t = cdata["author_topics"].get(a)
            if a_top_t and cmts_n >= 60:
                tot_corpus_items = max(1, sum(cdata["week_text_items"].values()))
                GENERIC_TOPICS = {"Trump / GEOTUS", "Democrats", "Winning / Based", "MAGA / America First", "Leftists / Commies"}
                best_spec = None
                for tn, cnt in a_top_t.items():
                    t_share = cnt / cmts_n
                    base_rate = max(0.0005, sum(cdata["term_weekly"].get(tn, Counter()).values()) / tot_corpus_items)
                    rel_lift = t_share / base_rate
                    if tn in GENERIC_TOPICS:
                        if cnt >= 50 and t_share >= 0.55:
                            is_catchphrase_troll = True
                            rem_reasons.append(f"obsessive catchphrase: '{tn}' in {cnt}/{cmts_n} cmts ({int(round(t_share*100))}%)")
                    else:
                        if cnt >= 20 and t_share >= 0.10 and rel_lift >= 10.0:
                            sc_t = min(100, int(t_share * 220 + min(30, rel_lift * 0.4) + min(22, cnt / 10)))
                            if best_spec is None or sc_t > best_spec[0]:
                                best_spec = (sc_t, tn, cnt, t_share, rel_lift)
                if best_spec is not None:
                    sc_t, t_name, t_cnt, t_share, rel_lift = best_spec
                    if sc_t > shill_score:
                        shill_score = sc_t
                        shill_target = f"Topic: {t_name}"
                    shill_reasons.append(
                        f"topic obsession: '{t_name}' in {t_cnt}/{cmts_n} cmts ({int(round(t_share*100))}% · {rel_lift:.0f}× site norm)"
                    )

            # Timezone guess, 10h shift concentration, and average comment length (pithiness)
            tz_label, _ = _guess_timezone(hrs, entropy, max_sleep_gap)
            shift_pct, shift_start_h = _max_10h_concentration(hrs)
            c_len_cnt = cdata["a_cmt_len_cnt"].get(a, 0)
            avg_cmt_len = round(cdata["a_cmt_len_sum"].get(a, 0) / c_len_cnt, 1) if c_len_cnt >= 20 else None

            # --- Selective, Informative Bot / Automation Score (0..100) ---
            # Requires genuine mechanical signals rather than mere high human volume!
            bot_score = 0
            bot_reasons: list[str] = []

            # 1. Circadian flatness (lack of human sleep trough across significant sample)
            if total_actions >= 200 and active_days >= 7:
                if entropy >= 0.96 and max_sleep_gap == 0:
                    bot_score += 48
                    bot_reasons.append(f"zero sleep trough (entropy {entropy}, 0h gap across {total_actions:,} actions)")
                elif entropy >= 0.94 and max_sleep_gap <= 1:
                    bot_score += 36
                    bot_reasons.append(f"flat 24/7 clock (entropy {entropy}, {max_sleep_gap}h gap)")
                elif entropy >= 0.92 and max_sleep_gap <= 2:
                    bot_score += 22
                    bot_reasons.append(f"near-24/7 cadence (entropy {entropy}, {max_sleep_gap}h gap)")

            # 2. Pure automated link feeder (hundreds of posts, near-zero comments)
            if posts_n >= 150 and cmts_n <= max(5, int(posts_n * 0.05)):
                bot_score += 38
                bot_reasons.append(f"automated link-feed signature ({posts_n:,} posts, {cmts_n} cmts)")
            elif posts_n >= 80 and cmts_n <= int(posts_n * 0.15):
                bot_score += 22
                bot_reasons.append(f"post-heavy feeder ({posts_n:,} posts, {cmts_n} cmts)")

            # 3. Copy-paste boilerplate spam
            if long_n >= 40 and dup_pct >= 45.0:
                bot_score += 42
                bot_reasons.append(f"{dup_pct}% duplicate/boilerplate text ({rep_sample[0]}x repeat)" if rep_sample else f"{dup_pct}% duplicate text")
            elif long_n >= 40 and dup_pct >= 28.0:
                bot_score += 24
                bot_reasons.append(f"{dup_pct}% repeated phrasing")

            # 4. Sub-60s new-post sniping
            if fast_n >= 25 and fast_rate >= 5.0:
                bot_score += 28
                bot_reasons.append(f"{fast_n} sub-60s snipes ({fast_rate}% of cmts)")
            elif fast_n >= 12 and fast_rate >= 3.5:
                bot_score += 15
                bot_reasons.append(f"{fast_n} sub-60s snipes ({fast_rate}%)")

            # 5. Extreme daily velocity combined with mechanical clock or copy-paste
            if cmts_per_day >= 65 and active_days >= 5 and (max_sleep_gap <= 3 or dup_pct >= 20):
                bot_score += 20
                bot_reasons.append(f"sustained {cmts_per_day} cmts/day")

            bot_score = min(100, bot_score)

            # --- Many Removals / Moderation Target Signal (0..100) ---
            rem_score = 0
            rem_reasons: list[str] = []
            if rem_n >= 40:
                rem_score += min(45, int(rem_n / 2))
                rem_reasons.append(f"{rem_n} comments removed")
            elif rem_n >= 15:
                rem_score += 22
                rem_reasons.append(f"{rem_n} comments removed")
            if rem_rate >= 20.0 and rem_n >= 10:
                rem_score += 32
                rem_reasons.append(f"{rem_rate}% removal rate")
            elif rem_rate >= 10.0 and rem_n >= 10:
                rem_score += 18
                rem_reasons.append(f"{rem_rate}% removal rate")
            if nuke_n >= 15:
                rem_score += 25
                rem_reasons.append(f"{nuke_n} nuked")
            if end_state == "banned":
                rem_score = min(100, rem_score + 15)
                rem_reasons.append("ended in mod nuke/ban")
            elif end_state == "muzzled":
                rem_score = min(100, rem_score + 12)
                rem_reasons.append("ended in auto-filter muzzle")
            rem_score = min(100, rem_score)

            # --- Rise & Fall (Burner / Consequential Churn) Score & Recency Impact ---
            burner_score = 0
            burner_reasons: list[str] = []
            if end_state in ("banned", "muzzled", "silent") and total_actions >= 60:
                if actions_per_day >= 20:
                    burner_score += 38
                    burner_reasons.append(f"high intensity ({actions_per_day}/day, {total_actions:,} actions)")
                elif actions_per_day >= 8 or total_actions >= 250:
                    burner_score += 25
                    burner_reasons.append(f"{total_actions:,} actions ({actions_per_day}/day)")

                if lifespan_days <= 21:
                    burner_score += 24
                    burner_reasons.append(f"short {lifespan_days}d burst ({first_day} → {last_day})")
                elif lifespan_days <= 60:
                    burner_score += 14
                    burner_reasons.append(f"{lifespan_days}d active window")

                if end_state == "banned":
                    burner_score += 26
                    burner_reasons.append(f"banned/nuked ({nuke_n} nukes, dark {gone_days}d)")
                elif end_state == "muzzled":
                    burner_score += 22
                    burner_reasons.append(f"auto-muzzled ({a_filter_rem[a]} filtered, dark {gone_days}d)")
                elif end_state == "silent" and total_actions >= 200:
                    burner_score += 18
                    burner_reasons.append(f"cleanly walked away {gone_days}d ago (0 ban tail)")
            elif (appeared_after_start or is_young_account) and actions_per_day >= 30 and total_actions >= 200:
                # Active surging new account!
                burner_score += 45
                burner_reasons.append(f"surging new account ({joined or first_day}, {actions_per_day}/day, still active)")

            burner_score = min(100, burner_score)

            # Recency-weighted Rise & Fall priority (most recent + consequential burners first!)
            # Accounts whose last_day is in Oct/Nov/Dec rank ahead of May/Jun burners of similar size
            recency_factor = max(0.25, 1.0 - (gone_days / 220.0))
            impact_factor = math.log10(max(10, total_actions)) / 3.5
            burner_rank = round(burner_score * (0.55 + 0.45 * recency_factor) * (0.7 + 0.3 * impact_factor), 1)

            # --- Sticky Sniper Score (0..100) ---
            sniper_score = 0
            if sniper_n >= 10:
                sniper_score = min(100, sniper_n * 3 + int(fast_rate * 4))

            # --- Vote Irregularity Score (0..100) ---
            vote_score = 0
            vote_reasons: list[str] = []
            sb_n = a_silent_boosts[a]
            fj_n = a_flat_jumps[a]
            sp_n = a_spikes[a]
            if sb_n >= 2:
                vote_score += min(50, sb_n * 16)
                vote_reasons.append(f"{sb_n} silent-boost posts (≥150 pts, ≤3 cmts)")
            elif sb_n == 1:
                vote_score += 18
                vote_reasons.append("1 silent-boost post (≥150 pts, ≤3 cmts)")
            if fj_n >= 1:
                vote_score += min(45, fj_n * 22)
                vote_reasons.append(f"{fj_n} flat-discussion score jump(s)")
            if sp_n >= 2:
                vote_score += min(40, sp_n * 10)
                vote_reasons.append(f"{sp_n} fast comment vote-bombs (≤75m)")
            elif sp_n == 1:
                vote_score += 12
                vote_reasons.append("1 fast comment vote-bomb (≤75m)")
            vote_score = min(100, vote_score)

            # --- Nuanced Primary Tier + Multi-Tag Assignment ---
            # Evaluate each independent signal cleanly so accounts with 2+ strong signals get multiple badges!
            # 'power' is strictly reserved for mostly organic high-volume contributors (no manip/bot/shill/troll/shadow/burner).
            is_modpet = (stickies_n >= 120 and costicky >= 3) or (stickies_n >= 15 and sticky_pct >= 30.0)
            is_bot = bot_score >= 42
            is_shill = shill_score >= 55
            is_manip = (sb_n + fj_n) >= 5 or vote_score >= 55
            is_troll = (
                is_catchphrase_troll
                or (end_state == "banned" and (rem_n >= 20 or nuke_n >= 12))
                or (rem_score >= 68 and stickies_n < 5)
            )
            is_burner = burner_score >= 55

            shadow_reasons: list[str] = []
            is_shadow = False
            if is_young_account and (cmts_n >= 2500 or (cmts_per_day >= 25.0 and cmts_n >= 1500)):
                is_shadow = True
                shadow_reasons.append(f"hyper-velocity young account ({joined} old, {cmts_n:,} cmts · {cmts_per_day}/day)")
            if shift_pct >= 92.0 and total_actions >= 500 and (stickies_n >= 40 or (avg_cmt_len is not None and avg_cmt_len <= 70 and cmts_n >= 500)):
                is_shadow = True
                pith = f", pithy {avg_cmt_len}c avg" if (avg_cmt_len is not None and avg_cmt_len <= 75) else ""
                shadow_reasons.append(f"rigid 10h shift ({shift_pct}% in {shift_start_h:02d}–{(shift_start_h+10)%24:02d} UTC, {stickies_n} stickies{pith})")
            if end_state == "active":
                if bot_score >= 45 and stickies_n >= 6 and rem_rate < 4.0:
                    is_shadow = True
                    shadow_reasons.append(f"24/7 cadence ({bot_score}) + {stickies_n} stickies with {rem_rate}% removals")
                elif stickies_n >= 15 and (lift_med or 0) >= 3.1 and rem_rate < 3.0:
                    is_shadow = True
                    shadow_reasons.append(f"unbadged {lift_med}x sticky boost across {stickies_n} stickies")
            elif (
                end_state == "silent"
                and actions_per_day >= 18.0
                and total_actions >= 250
                and lifespan_days <= 110
                and rem_rate < 3.0
                and gone_days >= 18
            ):
                is_shadow = True
                shadow_reasons.append(f"campaign-pace account ({actions_per_day}/day, {total_actions:,} total) went silent {gone_days}d ago unbanned")

            # Primary tier precedence
            if a in self.api_mods:
                tier = "mod"
            elif a in self.api_admins:
                tier = "admin"
            elif is_modpet:
                tier = "modpet"
            elif is_bot:
                tier = "bot"
            elif is_shill:
                tier = "shill"
            elif is_manip:
                tier = "manip"
            elif is_troll:
                tier = "troll"
            elif is_shadow:
                tier = "shadow"
            elif is_burner:
                tier = "burner"
            elif a in self.api_pros:
                tier = "pro"
            elif posts_n >= 100 or cmts_n >= 1500 or stickies_n >= 10:
                tier = "power"
            else:
                tier = "regular"

            # Secondary strong tags (up to 2 extra badges when multiple independent strong signals fire)
            extra_tags: list[str] = []
            if tier not in ("mod", "admin"):
                for t_lbl, cond in (
                    ("modpet", is_modpet),
                    ("manip", is_manip),
                    ("bot", is_bot),
                    ("shill", is_shill),
                    ("troll", is_troll),
                    ("shadow", is_shadow),
                    ("burner", is_burner),
                ):
                    if cond and t_lbl != tier and len(extra_tags) < 2:
                        extra_tags.append(t_lbl)

            self.priv_map[a] = tier

            power_score = 0
            power_reasons: list[str] = []
            if tier == "modpet":
                power_score += 45
                power_reasons.append(f"modpet: {stickies_n} stickies ({sticky_pct}%)")
            elif tier in ("mod", "admin"):
                power_score += 35
                power_reasons.append(f"flagged {tier}")
            elif tier == "power":
                power_score += 20
                power_reasons.append(f"high volume ({posts_n} posts, {cmts_n:,} cmts)")
            if costicky >= 2:
                power_score += 25
                power_reasons.append(f"co-sticky max {costicky} simultaneous")
            if lift_med is not None and lift_med >= 1.5:
                power_score += 20
                power_reasons.append(f"{lift_med}x sticky lift vs hi-reg")
            if stickies_n >= 50:
                power_score += 15
            power_score = min(100, power_score)

            wk_vec = [a_weeks[a].get(w, 0) for w in self.all_weeks]
            top_doms = [{"d": d, "n": c} for d, c in a_domains[a].most_common(4)]
            top_xhs = [{"h": h, "n": c} for h, c in a_x_handles[a].most_common(4)]

            b_id = author_bucket_id(a)
            prof = {
                "author": a,
                "b": b_id,
                "tier": tier,
                "tags": extra_tags,
                "end_state": end_state,
                "posts": posts_n,
                "comments": cmts_n,
                "stickies": stickies_n,
                "sticky_pct": sticky_pct,
                "avg_sticky_score": avg_s_score,
                "avg_nonsticky_score": avg_ns_score,
                "lift": lift_med,
                "costicky_max": costicky,
                "active_days": active_days,
                "first_day": first_day,
                "last_day": last_day,
                "lifespan_days": lifespan_days,
                "gone_days": gone_days,
                "cmts_per_day": cmts_per_day,
                "actions_per_day": actions_per_day,
                "karma": a_karma[a],
                "avg_cmt_score": round(a_karma[a] / max(1, cmts_n), 1),
                "threads": len(a_threads[a]),
                "hours_24": hrs,
                "weekly": wk_vec,
                "tz": tz_label,
                "shift_pct": shift_pct,
                "avg_cmt_len": avg_cmt_len,
                "entropy": entropy,
                "active_hrs": active_hrs,
                "sleep_gap": max_sleep_gap,
                "fast_cmts": fast_n,
                "fast_rate": fast_rate,
                "sticky_snipes": sniper_n,
                "sniper_score": sniper_score,
                "dup_pct": dup_pct,
                "removed": rem_n,
                "nuked": nuke_n,
                "filter_rem": a_filter_rem[a],
                "rem_rate": rem_rate,
                "rem_score": rem_score,
                "rem_reasons": rem_reasons,
                "shill_score": shill_score,
                "shill_target": shill_target,
                "shill_reasons": shill_reasons,
                "silent_boosts": sb_n,
                "flat_jumps": fj_n,
                "vote_spikes": sp_n,
                "mod_sticky_cmts": a_mod_sticky[a],
                "mod_first_cmts": a_mod_first[a],
                "joined": joined,
                "account_created_ms": u.get("created_ms"),
                "site_post_karma": u.get("post_score"),
                "site_cmt_karma": u.get("comment_score"),
                "bot_score": bot_score,
                "bot_reasons": bot_reasons,
                "burner_score": burner_score,
                "burner_rank": burner_rank,
                "burner_reasons": burner_reasons,
                "power_score": power_score,
                "power_reasons": power_reasons,
                "shadow_reasons": shadow_reasons,
                "vote_score": vote_score,
                "vote_reasons": vote_reasons,
            }
            self.author_profiles[a] = prof
            profiles.append(prof)

            # Populate instant Author Top Comments, Removed Comments & Top Posts bucket (64 small hash buckets!)
            top_c_sorted = sorted(a_top_cmts[a], key=lambda x: (x[0], x[1]), reverse=True)
            top_p_sorted = sorted(a_top_posts[a], key=lambda x: (x[0], x[1]), reverse=True)
            rem_c_sorted = sorted(cdata["a_rem_samples"].get(a, []), key=lambda x: x[0], reverse=True)
            self.author_top_buckets[b_id][a] = {
                "top_comments": [
                    {
                        "id": cid,
                        "post_id": pid,
                        "post_uuid": self.posts[pid]["uuid"] if pid in self.posts else "",
                        "post_title": _trunc(self.posts[pid]["title"], 85) if pid in self.posts else "",
                        "month": _day_str(cms)[:7],
                        "day": _day_str(cms),
                        "score": sc,
                        "text": _trunc(txt, 360),
                    }
                    for sc, cms, cid, pid, txt in top_c_sorted
                ],
                "removed_comments": [
                    {
                        "id": cid,
                        "post_id": pid,
                        "post_uuid": self.posts[pid]["uuid"] if pid in self.posts else "",
                        "post_title": _trunc(self.posts[pid]["title"], 85) if pid in self.posts else "",
                        "month": _day_str(cms)[:7],
                        "day": _day_str(cms),
                        "source": src_l,
                        "score": sc,
                        "text": txt,
                    }
                    for cms, cid, pid, src_l, sc, txt in rem_c_sorted
                ],
                "top_posts": [
                    {
                        "id": pid,
                        "uuid": self.posts[pid]["uuid"],
                        "month": self.posts[pid]["month"],
                        "day": self.posts[pid]["day"],
                        "title": _trunc(self.posts[pid]["title"], 105),
                        "domain": self.posts[pid]["domain"],
                        "x_handle": self.posts[pid]["x_handle"],
                        "score": self.posts[pid]["peak_score"],
                        "comments": self.posts[pid]["peak_comments"],
                        "is_stickied": self.posts[pid]["is_stickied"],
                    }
                    for _, _, pid in top_p_sorted
                    if pid in self.posts
                ],
                "top_domains": top_doms,
                "top_x_handles": top_xhs,
                "repeat_sample": {"count": rep_sample[0], "text": rep_sample[1]} if rep_sample else None,
            }

        for sp in self.comment_spikes:
            sp["tier"] = self.priv_map.get(sp["author"], "regular")
        for lst in cdata["day_notable_removals"].values():
            for r in lst:
                r["tier"] = self.priv_map.get(r["author"], "regular")

        profiles.sort(
            key=lambda x: (
                max(x["bot_score"], x["burner_score"], x["shill_score"], x["rem_score"], x["power_score"], x["vote_score"]),
                x["stickies"] * 10 + x["posts"] + x["comments"] * 0.1,
            ),
            reverse=True,
        )
        return profiles

    # ------------------------------------------------------------------
    # Stage 6: Vitality Decline, Domains & @handles, Days, Months, Manifest
    # ------------------------------------------------------------------
    def build_exports(self, cdata: dict[str, Any], shard_meta: list[dict]) -> dict[str, Any]:
        print("  [6/6] Building vitality/decline series, X/@handle intelligence, calendar & manifest...")
        day_posts: dict[str, list[dict]] = defaultdict(list)
        week_posts: dict[str, list[dict]] = defaultdict(list)
        month_posts: dict[str, list[dict]] = defaultdict(list)

        for p in self.posts.values():
            day_posts[p["day"]].append(p)
            week_posts[p["week"]].append(p)
            month_posts[p["month"]].append(p)

        all_days = sorted(set(day_posts.keys()) | set(cdata["day_cmts"].keys()))
        all_months = sorted({d[:7] for d in all_days})

        # --- Platform Vitality & Decline Weekly Series ---
        # Track first_week and last_week across ALL authors + per-week arrival/departure drill-down lists
        author_first_wk: dict[str, str] = {}
        author_last_wk: dict[str, str] = {}
        for wk in self.all_weeks:
            active_in_wk = set(cdata["week_cmt_authors"].get(wk, set())) | {
                p["author"] for p in week_posts.get(wk, []) if p["author"] != "[unknown]"
            }
            for a in active_in_wk:
                if a not in author_first_wk:
                    author_first_wk[a] = wk
                author_last_wk[a] = wk

        new_by_wk_authors: dict[str, list[str]] = defaultdict(list)
        gone_by_wk_authors: dict[str, list[str]] = defaultdict(list)
        for a, wk in author_first_wk.items():
            new_by_wk_authors[wk].append(a)
        for a, wk in author_last_wk.items():
            gone_by_wk_authors[wk].append(a)

        def _turnover_author_summary(a: str) -> dict[str, Any]:
            pr = self.author_profiles.get(a)
            if pr:
                return {
                    "author": a,
                    "tier": pr["tier"],
                    "end_state": pr["end_state"],
                    "posts": pr["posts"],
                    "comments": pr["comments"],
                    "removed": pr["removed"],
                    "nuked": pr["nuked"],
                    "joined": pr["joined"],
                    "first_day": pr["first_day"],
                    "last_day": pr["last_day"],
                }
            return {
                "author": a,
                "tier": "regular",
                "end_state": "silent",
                "posts": 0,
                "comments": cdata["a_cmts"].get(a, 0),
                "removed": cdata["a_removed"].get(a, 0),
                "nuked": cdata["a_nuked"].get(a, 0),
                "joined": None,
                "first_day": cdata["a_first_day"].get(a, ""),
                "last_day": cdata["a_last_day"].get(a, ""),
            }

        vitality_weekly = []
        for idx, wk in enumerate(self.all_weeks):
            w_posts = week_posts.get(wk, [])
            w_cmts = cdata["week_cmts"].get(wk, 0)
            w_stickies = [p for p in w_posts if p["is_stickied"]]
            w_regs = [p for p in w_posts if not p["is_stickied"]]
            w_p_authors = {p["author"] for p in w_posts if p["author"] != "[unknown]"}
            w_c_authors = cdata["week_cmt_authors"].get(wk, set())
            w_all_authors = w_p_authors | w_c_authors

            avg_post_score = round(sum(p["peak_score"] for p in w_posts) / max(1, len(w_posts)), 1)
            avg_sticky_score = round(sum(p["peak_score"] for p in w_stickies) / max(1, len(w_stickies)), 1) if w_stickies else 0.0
            avg_reg_score = round(sum(p["peak_score"] for p in w_regs) / max(1, len(w_regs)), 1) if w_regs else 0.0
            avg_cmts_per_post = round(sum(p["peak_comments"] for p in w_posts) / max(1, len(w_posts)), 2)
            avg_cmt_score = round(cdata["week_cmt_score_sum"].get(wk, 0) / max(1, w_cmts), 2)
            start_d = min((p["day"] for p in w_posts), default="")

            new_raw = new_by_wk_authors.get(wk, []) if idx > 0 else []
            gone_raw = gone_by_wk_authors.get(wk, []) if idx < len(self.all_weeks) - 2 else []

            dep_banned = dep_muzzled = dep_silent = 0
            for a in gone_raw:
                es = self.author_profiles[a]["end_state"] if a in self.author_profiles else "silent"
                if es == "banned":
                    dep_banned += 1
                elif es == "muzzled":
                    dep_muzzled += 1
                else:
                    dep_silent += 1

            new_top = sorted(
                [_turnover_author_summary(a) for a in new_raw],
                key=lambda x: x["posts"] * 3 + x["comments"],
                reverse=True,
            )[:15]
            gone_top = sorted(
                [_turnover_author_summary(a) for a in gone_raw],
                key=lambda x: x["posts"] * 3 + x["comments"],
                reverse=True,
            )[:15]

            vitality_weekly.append(
                {
                    "week": wk,
                    "start_day": start_d,
                    "days_covered": len({p["day"] for p in w_posts}),
                    "posts": len(w_posts),
                    "comments": w_cmts,
                    "stickies": len(w_stickies),
                    "active_authors": len(w_all_authors),
                    "post_authors": len(w_p_authors),
                    "cmt_authors": len(w_c_authors),
                    "avg_post_score": avg_post_score,
                    "avg_sticky_score": avg_sticky_score,
                    "avg_reg_score": avg_reg_score,
                    "avg_cmts_per_post": avg_cmts_per_post,
                    "avg_cmt_score": avg_cmt_score,
                    "removals": cdata["week_removals"].get(wk, 0),
                    "nukes": cdata["week_nukes"].get(wk, 0),
                    "new_authors": len(new_raw),
                    "departed_authors": len(gone_raw),
                    "departed_banned": dep_banned,
                    "departed_muzzled": dep_muzzled,
                    "departed_silent": dep_silent,
                    "new_top": new_top,
                    "departed_top": gone_top,
                }
            )

        # --- Domain Ecosystem & X (@handle) Extraction ---
        media_buckets: Counter[str] = Counter()
        media_stickies: Counter[str] = Counter()
        dom_posts: Counter[str] = Counter()
        dom_stickies: Counter[str] = Counter()
        dom_score_sum: Counter[str] = Counter()
        dom_authors: dict[str, Counter[str]] = defaultdict(Counter)

        xh_posts: Counter[str] = Counter()
        xh_stickies: Counter[str] = Counter()
        xh_score_sum: Counter[str] = Counter()
        xh_authors: dict[str, Counter[str]] = defaultdict(Counter)

        for p in self.posts.values():
            mb = classify_media_bucket(p["domain"], p["link"])
            media_buckets[mb] += 1
            if p["is_stickied"]:
                media_stickies[mb] += 1

            d = p["domain"]
            if d:
                dom_posts[d] += 1
                dom_score_sum[d] += p["peak_score"]
                dom_authors[d][p["author"]] += 1
                if p["is_stickied"]:
                    dom_stickies[d] += 1

            xh = p["x_handle"]
            if xh:
                xh_posts[xh] += 1
                xh_score_sum[xh] += p["peak_score"]
                xh_authors[xh][p["author"]] += 1
                if p["is_stickied"]:
                    xh_stickies[xh] += 1

        domains_full = []
        for d, cnt in dom_posts.most_common(80):
            top_a, top_ac = dom_authors[d].most_common(1)[0]
            domains_full.append(
                {
                    "domain": d,
                    "category": classify_media_bucket(d, ""),
                    "posts": cnt,
                    "stickies": dom_stickies[d],
                    "sticky_pct": round(100.0 * dom_stickies[d] / cnt, 1),
                    "avg_score": round(dom_score_sum[d] / cnt, 1),
                    "unique_authors": len(dom_authors[d]),
                    "top_author": top_a,
                    "top_author_tier": self.priv_map.get(top_a, "regular"),
                    "top_author_pct": round(100.0 * top_ac / cnt, 1),
                }
            )

        x_handles_full = []
        for xh, cnt in xh_posts.most_common(80):
            top_a, top_ac = xh_authors[xh].most_common(1)[0]
            x_handles_full.append(
                {
                    "handle": xh,
                    "posts": cnt,
                    "stickies": xh_stickies[xh],
                    "sticky_pct": round(100.0 * xh_stickies[xh] / cnt, 1),
                    "avg_score": round(xh_score_sum[xh] / cnt, 1),
                    "unique_authors": len(xh_authors[xh]),
                    "top_author": top_a,
                    "top_author_tier": self.priv_map.get(top_a, "regular"),
                    "top_author_pct": round(100.0 * top_ac / cnt, 1),
                }
            )

        media_summary = [
            {
                "category": cat,
                "posts": cnt,
                "share_pct": round(100.0 * cnt / max(1, len(self.posts)), 1),
                "stickies": media_stickies[cat],
                "sticky_pct": round(100.0 * media_stickies[cat] / max(1, cnt), 1),
            }
            for cat, cnt in media_buckets.most_common()
        ]

        # --- Calendar & Day Dossiers ---
        calendar_days: list[dict[str, Any]] = []
        day_dossiers: dict[str, dict[str, Any]] = {}
        raw_day_metrics: dict[str, dict[str, Any]] = {}

        for day in all_days:
            plist = day_posts.get(day, [])
            stickies = [p for p in plist if p["is_stickied"]]
            regs = [p for p in plist if not p["is_stickied"]]
            inst_stickies = [
                p for p in stickies
                if p["first_sticky_ms"] and (p["first_sticky_ms"] - p["created_ms"]) <= 600_000
            ]
            failed_stickies = [
                p for p in stickies
                if p["peak_score"] < max(80, self.day_hireg_median.get(day, 80) * 0.6)
            ]
            silent_boosts = [p for p in plist if p["is_silent_boost"]]
            flat_jumps = [p for p in plist if p["flat_jump_score"] >= 80]
            spikes = cdata["day_spikes"].get(day, [])
            rems = cdata["day_removals"].get(day, 0)
            nukes = cdata["day_nukes"].get(day, 0)
            mod_rems = cdata["day_mod_removals"].get(day, 0)
            cmts_n = cdata["day_cmts"].get(day, 0)

            s_avg = round(sum(p["peak_score"] for p in stickies) / len(stickies), 1) if stickies else 0.0
            r_avg = round(sum(p["peak_score"] for p in regs) / len(regs), 1) if regs else 0.0
            p_avg = round(sum(p["peak_score"] for p in plist) / len(plist), 1) if plist else 0.0
            c_avg = round(cdata["day_cmt_score_sum"].get(day, 0) / max(1, cmts_n), 2)
            uniq_a = len(cdata["day_cmt_authors"].get(day, set()) | {p["author"] for p in plist if p["author"] != "[unknown]"})
            hr_med = round(self.day_hireg_median.get(day, 0.0), 1)

            raw_anom = (
                len(spikes) * 3.0
                + len(silent_boosts) * 5.0
                + len(flat_jumps) * 6.0
                + nukes * 0.4
                + mod_rems * 0.5
                + len(failed_stickies) * 2.0
                + len(inst_stickies) * 1.5
            )
            raw_day_metrics[day] = {
                "day": day,
                "month": day[:7],
                "posts": len(plist),
                "comments": cmts_n,
                "active_authors": uniq_a,
                "avg_post_score": p_avg,
                "avg_cmt_score": c_avg,
                "stickies": len(stickies),
                "hi_reg": hr_med,
                "sticky_avg": s_avg,
                "reg_avg": r_avg,
                "removals": rems,
                "nukes": nukes,
                "mod_removals": mod_rems,
                "vote_spikes": len(spikes) + len(silent_boosts) + len(flat_jumps),
                "raw_anom": raw_anom,
                "_stickies": stickies,
                "_silent_boosts": silent_boosts,
                "_flat_jumps": flat_jumps,
                "_inst_stickies": inst_stickies,
                "_failed_stickies": failed_stickies,
                "_spikes": spikes,
            }

        max_anom = max((m["raw_anom"] for m in raw_day_metrics.values()), default=1.0) or 1.0

        for day in all_days:
            m = raw_day_metrics[day]
            anom_score = min(100, int(round(100.0 * math.sqrt(m["raw_anom"] / max_anom))))
            cal_row = {
                "day": day,
                "posts": m["posts"],
                "comments": m["comments"],
                "active_authors": m["active_authors"],
                "avg_post_score": m["avg_post_score"],
                "avg_cmt_score": m["avg_cmt_score"],
                "stickies": m["stickies"],
                "hi_reg": m["hi_reg"],
                "sticky_avg": m["sticky_avg"],
                "reg_avg": m["reg_avg"],
                "removals": m["removals"],
                "nukes": m["nukes"],
                "mod_removals": m["mod_removals"],
                "vote_spikes": m["vote_spikes"],
                "anomaly": anom_score,
            }
            calendar_days.append(cal_row)

            hr_posts = [0] * 24
            hr_stickies = [0] * 24
            for p in day_posts.get(day, []):
                hr_posts[_utc_hour(p["created_ms"])] += 1
                if p["is_stickied"] and p["first_sticky_ms"]:
                    hr_stickies[_utc_hour(p["first_sticky_ms"])] += 1

            sticky_items = []
            for p in sorted(m["_stickies"], key=lambda x: x["first_sticky_ms"] or x["created_ms"]):
                ttl_min = (
                    round((p["first_sticky_ms"] - p["created_ms"]) / 60_000.0, 1)
                    if p["first_sticky_ms"]
                    else None
                )
                dur_min = (
                    round((p["last_sticky_ms"] - p["first_sticky_ms"]) / 60_000.0, 1)
                    if (p["first_sticky_ms"] and p["last_sticky_ms"])
                    else 0.0
                )
                snaps = self.post_snaps_by_id.get(p["id"], [])
                if len(snaps) > 36:
                    step = len(snaps) / 36.0
                    snaps = [snaps[int(i * step)] for i in range(35)] + [snaps[-1]]
                curve = [[int((s[0] - p["created_ms"]) / 60_000), s[1], s[2], s[3]] for s in snaps]
                sticky_items.append(
                    {
                        "id": p["id"],
                        "uuid": p["uuid"],
                        "title": _trunc(p["title"], 140),
                        "author": p["author"],
                        "tier": self.priv_map.get(p["author"], "regular"),
                        "domain": p["domain"],
                        "x_handle": p["x_handle"],
                        "created_ms": p["created_ms"],
                        "first_sticky_ms": p["first_sticky_ms"],
                        "ttl_min": ttl_min,
                        "dur_min": dur_min,
                        "peak_score": p["peak_score"],
                        "peak_comments": p["peak_comments"],
                        "lift": p["lift"],
                        "eng_ratio": p["eng_ratio"],
                        "curve": curve,
                    }
                )

            flagged_map: dict[int, dict] = {}
            for tag, lst in [
                ("silent_boost", m["_silent_boosts"]),
                ("flat_jump", m["_flat_jumps"]),
                ("failed_sticky", m["_failed_stickies"]),
                ("instant_sticky", m["_inst_stickies"]),
            ]:
                for p in lst:
                    if p["id"] not in flagged_map:
                        flagged_map[p["id"]] = {
                            "id": p["id"],
                            "uuid": p["uuid"],
                            "title": _trunc(p["title"], 130),
                            "author": p["author"],
                            "tier": self.priv_map.get(p["author"], "regular"),
                            "domain": p["domain"],
                            "created_ms": p["created_ms"],
                            "peak_score": p["peak_score"],
                            "peak_comments": p["peak_comments"],
                            "eng_ratio": p["eng_ratio"],
                            "flat_jump_score": p["flat_jump_score"],
                            "flat_jump_cmts": p["flat_jump_cmts"],
                            "flat_jump_dt_min": p["flat_jump_dt_min"],
                            "is_stickied": p["is_stickied"],
                            "flags": [tag],
                        }
                    else:
                        if tag not in flagged_map[p["id"]]["flags"]:
                            flagged_map[p["id"]]["flags"].append(tag)

            flagged_posts = sorted(
                flagged_map.values(),
                key=lambda x: (len(x["flags"]), x["flat_jump_score"], x["peak_score"]),
                reverse=True,
            )[:40]

            day_authors = []
            for a, cnt in cdata["day_author_cmts"].get(day, Counter()).most_common(45):
                prof = self.author_profiles.get(a)
                if not prof:
                    continue
                if (
                    prof["bot_score"] >= 35
                    or prof["burner_score"] >= 35
                    or prof["rem_score"] >= 40
                    or prof["vote_score"] >= 25
                    or prof["tier"] in ("mod", "admin", "modpet", "bot", "shill", "troll", "shadow")
                ):
                    day_authors.append(
                        {
                            "author": a,
                            "tier": prof["tier"],
                            "end_state": prof["end_state"],
                            "day_cmts": cnt,
                            "bot_score": prof["bot_score"],
                            "burner_score": prof["burner_score"],
                            "rem_score": prof["rem_score"],
                            "vote_score": prof["vote_score"],
                            "rem_rate": prof["rem_rate"],
                        }
                    )

            top_c_day = sorted(cdata["day_top_cmts"].get(day, []), key=lambda x: (x[0], x[1]), reverse=True)
            day_top_comments_list = [
                {
                    "id": cid,
                    "post_id": pid,
                    "post_uuid": self.posts[pid]["uuid"] if pid in self.posts else "",
                    "post_title": _trunc(self.posts[pid]["title"], 90) if pid in self.posts else "",
                    "is_sticky_post": bool(self.posts[pid]["is_stickied"]) if pid in self.posts else False,
                    "author": auth,
                    "tier": self.priv_map.get(auth, "regular"),
                    "score": sc,
                    "created_ms": cms,
                    "text": _trunc(txt, 320),
                }
                for sc, cms, cid, pid, auth, txt in top_c_day
            ]

            banned_today = [
                {
                    "author": ap["author"],
                    "tier": ap["tier"],
                    "end_state": ap["end_state"],
                    "posts": ap["posts"],
                    "comments": ap["comments"],
                    "removed": ap["removed"],
                    "nuked": ap["nuked"],
                    "joined": ap["joined"],
                }
                for ap in self.author_profiles.values()
                if ap["last_day"] == day and ap["end_state"] in ("banned", "muzzled")
            ]
            banned_today.sort(key=lambda x: (x["comments"] + x["posts"] * 5), reverse=True)
            cal_row["banned_users"] = len(banned_today)

            day_dossiers[day] = {
                "day": day,
                "month": day[:7],
                "summary": cal_row,
                "hourly": {
                    "posts": hr_posts,
                    "comments": cdata["day_hours"].get(day, [0] * 24),
                    "stickies": hr_stickies,
                    "removals": cdata["day_rem_hours"].get(day, [0] * 24),
                },
                "stickies": sticky_items,
                "top_comments": day_top_comments_list,
                "flagged_posts": flagged_posts,
                "vote_spikes": m["_spikes"][:25],
                "removals": cdata["day_notable_removals"].get(day, [])[:40],
                "banned_users": banned_today[:40],
                "flagged_authors": day_authors[:20],
            }

        # Monthly rollups
        month_briefs: dict[str, dict[str, Any]] = {}
        for ym in all_months:
            mdays = [d for d in calendar_days if d["day"].startswith(ym)]
            mposts = month_posts.get(ym, [])
            mstickies = [p for p in mposts if p["is_stickied"]]

            heatmap = [[0] * 24 for _ in range(7)]
            ttl_vals: list[float] = []
            dur_vals: list[float] = []
            for p in mstickies:
                if p["first_sticky_ms"]:
                    heatmap[_utc_dow(p["first_sticky_ms"])][_utc_hour(p["first_sticky_ms"])] += 1
                    ttl_vals.append(max(0.0, (p["first_sticky_ms"] - p["created_ms"]) / 60_000.0))
                if p["first_sticky_ms"] and p["last_sticky_ms"]:
                    dur_vals.append(max(0.0, (p["last_sticky_ms"] - p["first_sticky_ms"]) / 3_600_000.0))

            priv_share: Counter[str] = Counter(self.priv_map.get(p["author"], "regular") for p in mstickies)
            ms_arr = cdata["month_removal_sticky"][ym]

            month_briefs[ym] = {
                "month": ym,
                "kpis": {
                    "posts": sum(d["posts"] for d in mdays),
                    "comments": sum(d["comments"] for d in mdays),
                    "stickies": len(mstickies),
                    "removals": sum(d["removals"] for d in mdays),
                    "nukes": sum(d["nukes"] for d in mdays),
                    "vote_spikes": sum(d["vote_spikes"] for d in mdays),
                    "mod_seeded_pct": round(100.0 * len(cdata["month_sticky_has_mod"][ym]) / max(1, len(mstickies)), 1),
                    "sticky_rem_rate": round(100.0 * ms_arr[1] / max(1, ms_arr[0]), 2),
                    "reg_rem_rate": round(100.0 * ms_arr[3] / max(1, ms_arr[2]), 2),
                    "median_ttl_min": round(_median(ttl_vals), 1) if ttl_vals else None,
                    "median_dur_hr": round(_median(dur_vals), 1) if dur_vals else None,
                },
                "days": mdays,
                "heatmap": heatmap,
                "privilege_share": dict(priv_share),
            }

        # Weekly HHI concentration
        week_stickies: dict[str, Counter[str]] = defaultdict(Counter)
        for p in self.posts.values():
            if p["is_stickied"] and p["first_sticky_ms"]:
                week_stickies[_week_str(p["first_sticky_ms"])][p["author"]] += 1

        weekly_hhi = []
        for wk in sorted(week_stickies.keys()):
            ctr = week_stickies[wk]
            tot = sum(ctr.values())
            hhi = sum((c / tot) ** 2 for c in ctr.values()) if tot else 0.0
            top_a, top_c = ctr.most_common(1)[0]
            weekly_hhi.append(
                {
                    "week": wk,
                    "stickies": tot,
                    "authors": len(ctr),
                    "hhi": round(hhi, 4),
                    "top_author": top_a,
                    "top_share": round(100.0 * top_c / tot, 1),
                }
            )

        global_hm = [[0] * 24 for _ in range(7)]
        for mb in month_briefs.values():
            for d_i in range(7):
                for h_i in range(24):
                    global_hm[d_i][h_i] += mb["heatmap"][d_i][h_i]

        global_rem_sources: Counter[str] = Counter()
        global_rem_age: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        for ym in all_months:
            global_rem_sources.update(cdata["month_removal_sources"][ym])
            for cohort, vals in cdata["month_rem_by_age"][ym].items():
                global_rem_age[cohort][0] += vals[0]
                global_rem_age[cohort][1] += vals[1]

        global_rem_age_list = [
            {
                "cohort": c,
                "total": global_rem_age[c][0],
                "removed": global_rem_age[c][1],
                "rate": round(100.0 * global_rem_age[c][1] / max(1, global_rem_age[c][0]), 2),
            }
            for c in ("0-7d", "8-30d", "1-6m", "6m-2y", "2y+")
        ]

        top_silent_boosts = sorted(
            [p for p in self.posts.values() if p["is_silent_boost"]],
            key=lambda x: x["peak_score"],
            reverse=True,
        )[:200]
        top_flat_jumps = sorted(
            [p for p in self.posts.values() if p["flat_jump_score"] >= 80],
            key=lambda x: x["flat_jump_score"],
            reverse=True,
        )[:200]
        organic_ratios = [
            p["peak_score"] / p["peak_comments"]
            for p in self.posts.values()
            if p["peak_score"] >= 50 and p["peak_comments"] >= 5 and not p["is_stickied"]
        ]
        organic_median_ratio = round(float(_median(organic_ratios) or 9.5), 1)

        def _compact_post(p: dict) -> dict:
            return {
                "id": p["id"],
                "uuid": p["uuid"],
                "day": p["day"],
                "month": p["month"],
                "title": _trunc(p["title"], 120),
                "author": p["author"],
                "tier": self.priv_map.get(p["author"], "regular"),
                "domain": p["domain"],
                "x_handle": p["x_handle"],
                "peak_score": p["peak_score"],
                "peak_comments": p["peak_comments"],
                "eng_ratio": p["eng_ratio"],
                "flat_jump_score": p["flat_jump_score"],
                "flat_jump_cmts": p["flat_jump_cmts"],
                "flat_jump_dt_min": p["flat_jump_dt_min"],
                "is_stickied": p["is_stickied"],
            }

        clique_dir = cdata["clique_dir"]
        clique_threads = cdata["clique_threads"]
        a_st_rep = cdata["a_sticky_replies_total"]
        global_cliques = [
            {
                "a": pair[0],
                "b": pair[1],
                "tier_a": self.priv_map.get(pair[0], "regular"),
                "tier_b": self.priv_map.get(pair[1], "regular"),
                "tz_a": self.author_profiles[pair[0]]["tz"] if pair[0] in self.author_profiles else "",
                "tz_b": self.author_profiles[pair[1]]["tz"] if pair[1] in self.author_profiles else "",
                "replies": cnt,
                "a_to_b": clique_dir.get((pair[0], pair[1]), 0),
                "b_to_a": clique_dir.get((pair[1], pair[0]), 0),
                "shared_threads": len(clique_threads.get(pair, set())),
                "a_pct": round(100.0 * cnt / max(1, a_st_rep.get(pair[0], 1)), 1),
                "b_pct": round(100.0 * cnt / max(1, a_st_rep.get(pair[1], 1)), 1),
            }
            for pair, cnt in cdata["global_cliques"].most_common(45)
            if cnt >= 10
        ]

        # Fetch up to 20 actual mutual sticky-thread reply comments for each of the top 45 Reply Cliques!
        clique_exchanges: dict[str, list[dict]] = {}
        clique_pair_set = {(c["a"], c["b"]) for c in global_cliques}
        clique_users = sorted({u for pair in clique_pair_set for u in pair})
        if clique_users:
            q_u = ",".join("?" for _ in clique_users)
            sticky_pids = {pid for pid, p in self.posts.items() if p["is_stickied"]}
            raw_pair_msgs: dict[str, list[dict]] = defaultdict(list)
            for c_id, c_pid, c_auth, c_par_auth, c_sc, c_ms, c_txt in self.conn.execute(
                f"""
                SELECT c.id, c.post_id, c.author, p.author, c.score, c.created_ms, c.raw_content
                FROM comments c
                JOIN comments p ON p.id = c.comment_parent_id
                WHERE c.author IN ({q_u}) AND p.author IN ({q_u})
                  AND c.author != p.author
                  AND c.raw_content IS NOT NULL AND c.raw_content != ''
                ORDER BY c.created_ms DESC
                """,
                clique_users + clique_users,
            ):
                if c_pid not in sticky_pids:
                    continue
                pk = (c_auth, c_par_auth) if c_auth < c_par_auth else (c_par_auth, c_auth)
                if pk not in clique_pair_set:
                    continue
                kstr = f"{pk[0]}|{pk[1]}"
                if len(raw_pair_msgs[kstr]) >= 20:
                    continue
                po = self.posts.get(c_pid)
                raw_pair_msgs[kstr].append(
                    {
                        "day": _day_str(c_ms),
                        "author": c_auth,
                        "target": c_par_auth,
                        "score": c_sc or 0,
                        "post_id": c_pid,
                        "post_uuid": po["uuid"] if po else "",
                        "post_title": _trunc(po["title"], 80) if po else "",
                        "month": _day_str(c_ms)[:7],
                        "text": _trunc(c_txt, 260),
                    }
                )
            clique_exchanges = dict(raw_pair_msgs)

        # Shift Heatmap & HHI concrete summary stats (Top 25 sticky monopolists + richer concentration metrics)
        sticky_author_counts = Counter(p["author"] for p in self.posts.values() if p["is_stickied"])
        tot_stickies_all = max(1, sum(sticky_author_counts.values()))
        top_sticky_monopolists = [
            {
                "author": sa,
                "tier": self.priv_map.get(sa, "regular"),
                "tz": self.author_profiles[sa]["tz"] if sa in self.author_profiles else "",
                "stickies": scnt,
                "share_pct": round(100.0 * scnt / tot_stickies_all, 1),
            }
            for sa, scnt in sticky_author_counts.most_common(25)
        ]
        hr_sticky_totals = [sum(global_hm[d][h] for d in range(7)) for h in range(24)]
        best4_h = max(range(24), key=lambda h: sum(hr_sticky_totals[(h + k) % 24] for k in range(4)))
        quiet4_h = min(range(24), key=lambda h: sum(hr_sticky_totals[(h + k) % 24] for k in range(4)))
        best4_cnt = sum(hr_sticky_totals[(best4_h + k) % 24] for k in range(4))
        quiet4_cnt = sum(hr_sticky_totals[(quiet4_h + k) % 24] for k in range(4))
        wd_stickies = sum(sum(global_hm[d]) for d in range(5)) / 5.0
        we_stickies = sum(sum(global_hm[d]) for d in (5, 6)) / 2.0
        hhi_vals = [x["hhi"] for x in weekly_hhi] or [0]
        shift_summary = {
            "peak_4h_utc": f"{best4_h:02d}:00–{(best4_h+4)%24:02d}:00 UTC",
            "peak_4h_cnt": best4_cnt,
            "peak_4h_pct": round(100.0 * best4_cnt / tot_stickies_all, 1),
            "quiet_4h_utc": f"{quiet4_h:02d}:00–{(quiet4_h+4)%24:02d}:00 UTC",
            "quiet_4h_cnt": quiet4_cnt,
            "quiet_4h_pct": round(100.0 * quiet4_cnt / tot_stickies_all, 1),
            "peak_to_quiet_ratio": round(best4_cnt / max(1, quiet4_cnt), 1),
            "weekday_avg_stickies": round(wd_stickies, 1),
            "weekend_avg_stickies": round(we_stickies, 1),
            "mean_hhi": int(round(sum(hhi_vals) / len(hhi_vals))),
            "peak_hhi": max(hhi_vals),
            "top1_share_pct": top_sticky_monopolists[0]["share_pct"] if top_sticky_monopolists else 0.0,
            "top5_share_pct": round(100.0 * sum(x["stickies"] for x in top_sticky_monopolists[:5]) / tot_stickies_all, 1),
            "top10_share_pct": round(100.0 * sum(x["stickies"] for x in top_sticky_monopolists[:10]) / tot_stickies_all, 1),
            "top25_share_pct": round(100.0 * sum(x["stickies"] for x in top_sticky_monopolists[:25]) / tot_stickies_all, 1),
            "unique_sticky_authors": len(sticky_author_counts),
        }

        priv_totals: Counter[str] = Counter(
            self.priv_map.get(p["author"], "regular")
            for p in self.posts.values()
            if p["is_stickied"]
        )
        tier_counts: Counter[str] = Counter(p["tier"] for p in self.author_profiles.values())
        end_counts: Counter[str] = Counter(p["end_state"] for p in self.author_profiles.values())

        # Build full 24-moderator roster (authoritative list only; no speculative partner guesses)
        mod_roster = []
        for mod_name in sorted(KNOWN_MODERATORS, key=lambda x: x.lower()):
            prof = self.author_profiles.get(mod_name)
            mod_roster.append(
                {
                    "author": mod_name,
                    "posts": prof["posts"] if prof else 0,
                    "stickies": prof["stickies"] if prof else 0,
                    "comments": prof["comments"] if prof else 0,
                    "mod_sticky_cmts": prof["mod_sticky_cmts"] if prof else 0,
                    "mod_first_cmts": prof["mod_first_cmts"] if prof else 0,
                    "active_days": prof["active_days"] if prof else 0,
                    "last_day": prof["last_day"] if prof else None,
                    "end_state": prof["end_state"] if prof else "silent",
                    "hours_24": prof["hours_24"] if prof else [0] * 24,
                    "tz": prof["tz"] if prof else "",
                    "joined": prof["joined"] if prof else None,
                }
            )
        mod_roster.sort(key=lambda x: (x["comments"] + x["posts"] * 5), reverse=True)

        # Build Top & Notable Posts payload (expanded & deduplicated for date-range filtering + endless scroll)
        all_posts_list = list(self.posts.values())
        posts_by_month: dict[str, list[dict]] = defaultdict(list)
        for p in all_posts_list:
            posts_by_month[p["month"]].append(p)

        def _union_with_monthly(global_top: list[dict], key_fn, per_month: int = 35, reverse: bool = True) -> list[dict]:
            seen_ids = {p["id"] for p in global_top}
            merged = list(global_top)
            for m_posts in posts_by_month.values():
                for p in sorted(m_posts, key=key_fn, reverse=reverse)[:per_month]:
                    if p["id"] not in seen_ids:
                        seen_ids.add(p["id"])
                        merged.append(p)
            merged.sort(key=key_fn, reverse=reverse)
            return merged

        top_by_score = _union_with_monthly(
            sorted(all_posts_list, key=lambda p: p["peak_score"], reverse=True)[:350],
            lambda p: p["peak_score"],
            per_month=35,
            reverse=True,
        )
        top_by_comments = _union_with_monthly(
            sorted(all_posts_list, key=lambda p: p["peak_comments"], reverse=True)[:350],
            lambda p: p["peak_comments"],
            per_month=35,
            reverse=True,
        )
        instant_stickies_all = sorted(
            [
                p for p in all_posts_list
                if p["is_stickied"] and p["first_sticky_ms"] and 0 <= (p["first_sticky_ms"] - p["created_ms"]) <= 600_000
            ],
            key=lambda p: (p["first_sticky_ms"] - p["created_ms"], -p["peak_score"]),
        )[:300]
        failed_stickies_all = sorted(
            [
                p for p in all_posts_list
                if p["is_stickied"] and p["peak_score"] < max(80, self.day_hireg_median.get(p["day"], 80) * 0.6)
            ],
            key=lambda p: p["peak_score"],
        )[:300]
        longest_stickies_all = sorted(
            [p for p in all_posts_list if p["is_stickied"] and p["first_sticky_ms"] and p["last_sticky_ms"]],
            key=lambda p: (p["last_sticky_ms"] - p["first_sticky_ms"]),
            reverse=True,
        )[:300]

        def _post_card(p: dict) -> dict:
            ttl_m = round((p["first_sticky_ms"] - p["created_ms"]) / 60_000.0, 1) if p["first_sticky_ms"] else None
            dur_m = round((p["last_sticky_ms"] - p["first_sticky_ms"]) / 60_000.0, 1) if (p["first_sticky_ms"] and p["last_sticky_ms"]) else None
            return {
                "id": p["id"],
                "uuid": p["uuid"],
                "day": p["day"],
                "month": p["month"],
                "title": _trunc(p["title"], 130),
                "author": p["author"],
                "tier": self.priv_map.get(p["author"], "regular"),
                "domain": p["domain"],
                "x_handle": p["x_handle"],
                "peak_score": p["peak_score"],
                "peak_comments": p["peak_comments"],
                "is_stickied": p["is_stickied"],
                "lift": p["lift"],
                "ttl_min": ttl_m,
                "dur_min": dur_m,
            }

        # Global Top 60 Comments for the new Comments dashboard
        top_cmts_sorted = sorted(cdata["global_top_cmts"], key=lambda x: (x[0], x[1]), reverse=True)
        top_comments_global = [
            {
                "id": cid,
                "post_id": pid,
                "post_uuid": self.posts[pid]["uuid"] if pid in self.posts else "",
                "post_title": _trunc(self.posts[pid]["title"], 90) if pid in self.posts else "",
                "is_sticky_post": bool(self.posts[pid]["is_stickied"]) if pid in self.posts else False,
                "author": auth,
                "tier": self.priv_map.get(auth, "regular"),
                "day": _day_str(cms),
                "month": _day_str(cms)[:7],
                "score": sc,
                "text": _trunc(txt, 360),
            }
            for sc, cms, cid, pid, auth, txt in top_cmts_sorted
        ]

        # Build DAILY + WEEKLY Narrative & Sentiment Pulse + Top 8 Voices per topic
        narrative_rows = []
        wk_totals = [max(1, cdata["week_text_items"].get(wk, 1)) for wk in self.all_weeks]
        day_totals = [max(1, cdata["day_text_items"].get(d, 1)) for d in all_days]
        for t_name, t_cat, _, _, _ in NARRATIVE_TERMS:
            ctr = cdata["term_weekly"].get(t_name, Counter())
            counts = [ctr.get(wk, 0) for wk in self.all_weeks]
            dctr = cdata["term_daily"].get(t_name, Counter())
            d_counts = [dctr.get(d, 0) for d in all_days]
            tot_hits = sum(counts)
            rates = [round(10000.0 * counts[i] / wk_totals[i], 1) for i in range(len(self.all_weeks))]
            d_rates = [round(10000.0 * d_counts[i] / day_totals[i], 1) for i in range(len(all_days))]
            peak_idx = max(range(len(rates)), key=lambda i: rates[i]) if rates else 0
            peak_d_idx = max(range(len(d_rates)), key=lambda i: d_rates[i]) if d_rates else 0
            # Top 8 users mentioning this topic most (with % of that user's total comments!)
            ta_ctr = cdata["term_authors"].get(t_name, Counter())
            top_users = []
            for ua, ucnt in ta_ctr.most_common(12):
                if ua == "[unknown]" or ucnt < 5:
                    continue
                u_tot = max(1, cdata["a_cmts"].get(ua, 0) + (self.author_profiles[ua]["posts"] if ua in self.author_profiles else 0))
                top_users.append(
                    {
                        "author": ua,
                        "tier": self.priv_map.get(ua, "regular"),
                        "hits": ucnt,
                        "pct": round(100.0 * ucnt / u_tot, 1),
                    }
                )
                if len(top_users) >= 8:
                    break
            narrative_rows.append(
                {
                    "term": t_name,
                    "category": t_cat,
                    "total": tot_hits,
                    "counts": counts,
                    "rates": rates,
                    "day_counts": d_counts,
                    "day_rates": d_rates,
                    "peak_week": self.all_weeks[peak_idx] if self.all_weeks else "",
                    "peak_day": all_days[peak_d_idx] if all_days else "",
                    "peak_rate": d_rates[peak_d_idx] if d_rates else 0.0,
                    "top_users": top_users,
                }
            )

        # Count ALL users carrying each badge (primary tier OR secondary tags) for accurate Overview Archetypes
        badge_counts: Counter[str] = Counter()
        for prof in self.author_profiles.values():
            badge_counts[prof["tier"]] += 1
            for tg in prof.get("tags", []):
                badge_counts[tg] += 1

        # Compact overview highlights so the front page loads in <50 KB without fetching authors.json!
        all_profs = list(self.author_profiles.values())
        ov_bots = sorted([a for a in all_profs if a["bot_score"] >= 35], key=lambda x: (-x["bot_score"], -x["comments"]))[:7]
        ov_modpets = sorted([a for a in all_profs if a["tier"] == "modpet"], key=lambda x: -x["stickies"])[:7]
        ov_burners = sorted([a for a in all_profs if a["burner_score"] >= 35], key=lambda x: -x["burner_rank"])[:8]

        def _mini_user(a: dict) -> dict:
            return {
                "author": a["author"],
                "tier": a["tier"],
                "end_state": a["end_state"],
                "gone_days": a["gone_days"],
                "first_day": a["first_day"],
                "last_day": a["last_day"],
                "posts": a["posts"],
                "comments": a["comments"],
                "stickies": a["stickies"],
                "sticky_pct": a["sticky_pct"],
                "lift": a["lift"],
                "actions_per_day": a["actions_per_day"],
                "rem_rate": a["rem_rate"],
                "rem_score": a["rem_score"],
                "bot_score": a["bot_score"],
                "sleep_gap": a["sleep_gap"],
                "hours_24": a["hours_24"],
                "weekly": a["weekly"],
                "burner_reasons": a["burner_reasons"][:1],
            }

        # Lean core.json for instant, ultra-low-bandwidth GitHub Pages boot
        core_manifest = {
            "generated_at": datetime.now(tz=timezone.utc).isoformat(),
            "date_range": {"start": all_days[0], "end": all_days[-1]},
            "weeks": self.all_weeks,
            "totals": {
                "posts": len(self.posts),
                "comments": sum(d["comments"] for d in calendar_days),
                "stickies": sum(d["stickies"] for d in calendar_days),
                "removals": sum(d["removals"] for d in calendar_days),
                "nukes": sum(d["nukes"] for d in calendar_days),
                "vote_spikes": len(self.comment_spikes),
                "unique_authors": self.unique_all_authors_total,
                "post_authors": self.unique_post_authors_total,
                "cmt_authors": self.unique_cmt_authors_total,
                "authors_profiled": len(self.author_profiles),
                "x_posts": sum(xh_posts.values()),
                "unique_x_handles": len(xh_posts),
                "unique_domains": len(dom_posts),
                "days": len(calendar_days),
                "months": len(all_months),
                "narrative_terms": len(narrative_rows),
                "cliques_count": len(global_cliques),
                "bots_shills_count": sum(1 for a in all_profs if a["bot_score"] >= 35 or a["shill_score"] >= 25),
                "vote_outliers_count": len(top_silent_boosts) + len(top_flat_jumps),
                "tier_counts": dict(tier_counts),
                "badge_counts": dict(badge_counts),
                "end_counts": dict(end_counts),
            },
            "months": all_months,
            "shards": shard_meta,
            "calendar": calendar_days,
            "vitality_weekly": vitality_weekly,
            "weekly_hhi": weekly_hhi,
            "global_heatmap": global_hm,
            "overview_highlights": {
                "top_bots": [_mini_user(a) for a in ov_bots],
                "top_modpets": [_mini_user(a) for a in ov_modpets],
                "top_burners": [_mini_user(a) for a in ov_burners],
                "top_x_handles": x_handles_full[:7],
            },
        }

        narratives_payload = {
            "days": all_days,
            "weeks": self.all_weeks,
            "week_starts": [
                next((w["start_day"] for w in vitality_weekly if w["week"] == wk), wk)
                for wk in self.all_weeks
            ],
            "terms": narrative_rows,
        }
        domains_payload = {
            "media_summary": media_summary,
            "top_domains": domains_full,
            "top_x_handles": x_handles_full,
        }
        # Deduplicate posts across the 5 tabs so repeated viral stickies are serialized only once
        post_items: list[dict] = []
        post_idx_map: dict[int, int] = {}

        def _index_list(plist: list[dict]) -> list[int]:
            out = []
            for p in plist:
                pid = p["id"]
                idx = post_idx_map.get(pid)
                if idx is None:
                    idx = len(post_items)
                    post_idx_map[pid] = idx
                    post_items.append(_post_card(p))
                out.append(idx)
            return out

        posts_hub_payload = {
            "items": post_items,
            "top_score": _index_list(top_by_score),
            "top_comments": _index_list(top_by_comments),
            "instant_stickies": _index_list(instant_stickies_all),
            "failed_stickies": _index_list(failed_stickies_all),
            "longest_stickies": _index_list(longest_stickies_all),
        }
        comments_hub_payload = {
            "top_comments": top_comments_global,
        }
        ops_payload = {
            "moderators": mod_roster,
            "global_heatmap": global_hm,
            "shift_summary": shift_summary,
            "top_sticky_monopolists": top_sticky_monopolists,
            "privilege_share": dict(priv_totals),
            "removal_sources": dict(global_rem_sources.most_common()),
            "removal_by_age": global_rem_age_list,
            "cliques": global_cliques,
            "organic_median_ratio": organic_median_ratio,
            "silent_boosts": [_compact_post(p) for p in top_silent_boosts],
            "flat_jumps": [_compact_post(p) for p in top_flat_jumps],
            "fast_comment_spikes": self.comment_spikes[:250],
        }

        return {
            "core": core_manifest,
            "narratives": narratives_payload,
            "domains": domains_payload,
            "posts_hub": posts_hub_payload,
            "comments_hub": comments_hub_payload,
            "ops": ops_payload,
            "clique_exchanges": clique_exchanges,
            "months": month_briefs,
            "days": day_dossiers,
            "author_top_buckets": self.author_top_buckets,
        }
