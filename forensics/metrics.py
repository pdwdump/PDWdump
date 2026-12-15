"""Core forensic analytics engine for pdw3 (v2).

Reads pdw2's patriots.db (read-only) and computes:
  1. Nuanced behavioral taxonomy:
     - mod / admin / pro (official site flags & curated mods)
     - modpet (users whose posts are stickied far above the site rate)
     - bot (flat 24/7 cadence, copy-paste boilerplate, sub-60s /new commenting)
     - shill (single-domain, single-@x_handle or single-topic pushers)
     - troll (heavy mod-removal / nuke targets, banned provocateurs, catchphrase spam)
     - burner (short-lived high-intensity accounts)
     - power (organic high-volume community regulars)
     - regular
  2. End-of-life status for inactive accounts (dark >= 15d):
     - banned (final comments wiped by nuke/moderator)
     - muzzled (final comments caught by communityFilter / Pending shadowban)
     - silent (cleanly stopped posting/commenting without ban/filter signature)
     - active (seen within last 15d)
  3. Platform Vitality & Decline series (weekly & monthly volume, unique authors, post/comment score decay, churn)
  4. Domain ecosystem & X/Twitter @handle extraction + single-source shill mapping
  5. Per-author All-Time Top Upvoted Comments (with full text!) & Top Posts sharded into 16 hash buckets
"""
from __future__ import annotations

import heapq
import math
import re
import sqlite3
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any

from . import KNOWN_MODERATORS
from .stories import discover_stories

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

# Curated Narrative Pulse terms, written from inside the board: its own slang, its factional fights,
# the groups it fixates on, and specific figures, rather than broad news buckets. Auto-discovered
# stories (forensics/stories.py) are added at build time.
# Format: (Display Label, Bucket, exact_words, prefix_stems, multi_word_phrases).
# Exact words are matched lowercased, except ones containing a capital letter ("ICE"), which only
# match written that way.
NARRATIVE_TERMS: list[tuple[str, str, tuple[str, ...], tuple[str, ...], tuple[str, ...]]] = [
    # 1. Community slang: how the board talks about itself and its mood
    ("Kek / Based", "Community Slang", ("kek", "keks", "kekd", "based", "basado"), (), ()),
    ("Pedes / Frens", "Community Slang", ("pede", "pedes", "fren", "frens", "centipede", "centipedes"), (), ()),
    ("Winning / 4D Chess", "Community Slang", ("winning",), (), ("tired of winning", "so much winning", "4d chess", "5d chess", "trust the plan", "enjoy the show")),
    ("Nothing Ever Happens", "Community Slang", (), (), ("nothing ever happens", "nothing will happen", "nothing will come of", "nobody goes to jail", "no one goes to jail", "nobody will go to jail", "no one will go to jail", "where are the arrests", "no arrests", "zero arrests")),
    ("Shills / Concern Trolls", "Community Slang", ("shill", "shills", "shilling", "shilly"), (), ("concern troll", "concern trolls", "concern trolling", "paid shill", "doomer shill")),
    ("Feds / Glowies", "Community Slang", ("feds", "glowie", "glowies", "glowing", "fedpost", "fedposting", "fedboy", "fedboys", "glowboy"), (), ("fed post", "fbi plant", "glows in the dark", "glow in the dark")),
    ("Doomers / Blackpill / Cope", "Community Slang", ("doomer", "doomers", "doomerism", "dooming", "blackpill", "blackpilled", "blackpilling", "cope", "coping", "copium", "seethe", "seething"), (), ("black pill",)),
    ("Boomers / Normies", "Community Slang", ("boomer", "boomers", "boomercon", "boomercons", "normie", "normies", "zoomer", "zoomers"), (), ()),
    ("Civil War / 1776", "Community Slang", ("1776", "secession", "secede"), (), ("civil war", "national divorce")),
    ("Two-Tier Justice", "Community Slang", (), (), ("two tier", "two tiered", "2 tier", "rules for thee", "rules for me but not for thee")),

    # 2. Factions & figures: personalities and the America First vs Israel First split
    ("Israel First vs America First", "Factions & Figures", ("israelfirst", "israelfirsters"), (), ("israel first", "israel firster", "israel firsters", "america first", "america last")),
    ("Massie", "Factions & Figures", ("massie",), (), ()),
    ("Tucker Carlson", "Factions & Figures", ("tucker",), (), ()),
    ("Candace Owens", "Factions & Figures", ("candace",), (), ()),
    ("Fuentes / Groypers", "Factions & Figures", ("fuentes", "groyper", "groypers", "groyp"), (), ()),
    ("Charlie & Erika Kirk / TPUSA", "Factions & Figures", ("tpusa", "erika", "kirk"), (), ("charlie kirk", "turning point")),
    ("Laura Loomer", "Factions & Figures", ("loomer",), (), ()),
    ("MTG", "Factions & Figures", ("mtg", "marjorie"), (), ("taylor greene",)),
    ("Elon / Grok", "Factions & Figures", ("elon", "musk", "grok"), (), ()),
    ("Bannon", "Factions & Figures", ("bannon",), (), ("war room",)),
    ("Shapiro / Levin / Neocons", "Factions & Figures", ("shapiro", "levin", "neocon", "neocons", "neoconservative", "neoconservatives"), (), ()),
    ("Vance / Rubio", "Factions & Figures", ("vance", "jdvance", "rubio"), (), ()),
    ("Hegseth", "Factions & Figures", ("hegseth",), (), ()),
    ("RINOs / Uniparty", "Factions & Figures", ("rino", "rinos", "uniparty"), (), ("uni party",)),

    # 3. Groups & identity: ethnic, religious and other groups discussed (slurs are counted under neutral labels)
    ("Jews / Judaism", "Groups & Identity", ("jew", "jews", "jewish", "jq", "zog", "kike", "kikes", "joo", "joos"), (), ("jewish question", "synagogue of satan", "chosen people")),
    ("Israel / AIPAC / Zionists", "Groups & Identity", ("israel", "israeli", "israelis", "netanyahu", "bibi", "aipac"), ("zionis",), ()),
    ("Indians / H-1B", "Groups & Identity", ("indian", "indians", "h1b", "h1bs", "jeet", "jeets", "pajeet", "pajeets", "saar", "saars", "poojeet"), (), ("h 1b", "do the needful")),
    ("Somalis", "Groups & Identity", ("somali", "somalis", "somalia", "somalian", "mogadishu"), (), ()),
    ("Muslims / Islam", "Groups & Identity", ("muslim", "muslims", "islam", "islamic", "islamist", "islamists", "mosque", "mosques", "sharia", "muzzie", "muzzies", "muzzy", "mudslime", "mudslimes", "jihad", "jihadist", "jihadists"), (), ()),
    ("Haitians", "Groups & Identity", ("haitian", "haitians", "haiti"), (), ()),
    ("Immigration / Deportation / ICE", "Groups & Identity", ("illegal", "illegals", "asylum", "remigration", "remigrate", "ICE"), ("deport",), ("illegal alien", "illegal aliens")),
    ("Trans / DEI", "Groups & Identity", ("trans", "transgender", "tranny", "trannies", "troon", "troons", "dei"), (), ()),

    # 4. Government & investigations
    ("Epstein Files", "Government & Investigations", ("epstein",), (), ("client list",)),
    ("Kash / Bondi / Bongino", "Government & Investigations", ("kash", "patel", "bondi", "bongino"), (), ()),
    ("Deep State / J6", "Government & Investigations", ("deepstate", "j6", "j6ers", "j6er"), (), ("deep state", "jan 6", "january 6")),
    ("Fauci / Vaccines", "Government & Investigations", ("fauci", "vax", "vaxx", "vaxxed", "jab", "jabbed", "mrna", "clotshot"), ("vaccin",), ()),
    ("RFK Jr / MAHA", "Government & Investigations", ("rfk", "maha", "tylenol", "fluoride"), (), ()),
    ("USAID / NGOs", "Government & Investigations", ("usaid", "ngo", "ngos"), (), ()),
    ("Election Fraud / Mail-in", "Government & Investigations", ("rigged", "rigging", "mailin"), (), ("stolen election", "election was stolen", "voter fraud", "election fraud", "mail in")),
    ("Midterms / Redistricting", "Government & Investigations", ("midterm", "midterms", "redistricting", "gerrymander", "gerrymandering"), (), ()),
    ("Shutdown / Filibuster", "Government & Investigations", ("shutdown", "filibuster", "filibustering"), (), ("shut down",)),
    ("Treason / Tribunals / Executions", "Government & Investigations", ("treason", "treasonous", "traitor", "traitors", "tribunal", "tribunals", "gitmo", "execution", "executions", "executed"), (), ("firing squad", "death penalty", "military tribunal", "military tribunals")),
    ("Indictments / Arrests", "Government & Investigations", ("indicted", "indictment", "indictments", "indict", "arrested", "arrests", "prosecuted", "prosecute", "prosecution", "convicted"), (), ("grand jury", "perp walk")),
    ("Courts / Judges / SCOTUS", "Government & Investigations", ("scotus", "judge", "judges", "injunction", "injunctions", "alito"), (), ("supreme court", "activist judge", "activist judges", "federal judge")),
    ("Pardons", "Government & Investigations", ("pardon", "pardons", "pardoned", "pardoning"), (), ()),
    ("CIA / Intelligence Agencies", "Government & Investigations", ("cia", "nsa", "dni", "odni", "gabbard"), (), ("intelligence community", "five eyes")),
    ("Russiagate / Comey / Brennan", "Government & Investigations", ("comey", "brennan", "clapper", "russiagate", "obamagate", "strzok"), (), ("crossfire hurricane", "steele dossier", "russia hoax")),
    ("National Guard / Insurrection Act", "Government & Investigations", ("guardsmen",), (), ("national guard", "insurrection act", "martial law")),

    # 5. Opposition figures: specific opponents, not "Democrats" in general
    ("Mamdani", "Opposition Figures", ("mamdani", "zohran"), (), ()),
    ("Obama", "Opposition Figures", ("obama", "obamas", "barack", "obummer"), (), ()),
    ("Biden / Autopen", "Opposition Figures", ("biden", "bidens", "autopen"), (), ("biden crime family",)),
    ("Clintons", "Opposition Figures", ("hillary", "clinton", "clintons"), (), ()),
    ("Newsom / Pritzker / Walz", "Opposition Figures", ("newsom", "newscum", "pritzker", "walz"), (), ()),
    ("AOC / Squad", "Opposition Figures", ("aoc", "tlaib", "crockett"), (), ()),
    ("Schumer / Pelosi / Jeffries", "Opposition Figures", ("schumer", "pelosi", "jeffries"), (), ()),
    ("Antifa / No Kings", "Opposition Figures", ("antifa",), (), ("no kings",)),
    ("Soros / Globalists", "Opposition Figures", ("soros", "globalist", "globalists", "globalism", "wef", "davos"), (), ()),

    # 6. Policy & issues
    ("Guns / 2A", "Policy & Issues", ("2a", "atf", "nfa", "nra"), (), ("second amendment", "gun ban", "gun control", "red flag", "ar 15", "assault weapons")),
    ("Censorship / Free Speech", "Policy & Issues", ("censorship", "censored", "censor", "disinformation", "misinformation", "deplatformed"), (), ("free speech", "hate speech")),
    ("Spending / Fraud / Tax Dollars", "Policy & Issues", ("fraud", "embezzlement", "embezzled", "grift", "grifters", "laundering", "kickbacks", "boondoggle"), (), ("tax dollars", "taxpayer money", "taxpayer dollars", "money laundering", "waste fraud")),
    ("Welfare / Medicaid / SNAP", "Policy & Issues", ("welfare", "medicaid", "ebt"), (), ("food stamps", "snap benefits")),
    ("Healthcare / Obamacare", "Policy & Issues", ("obamacare", "aca", "medicare", "healthcare"), (), ("health care", "health insurance")),
    ("The Fed / Interest Rates", "Policy & Issues", ("powell",), (), ("federal reserve", "interest rate", "interest rates", "rate cut", "rate cuts")),

    # 7. World & economy
    ("Venezuela / Boat Strikes", "World & Economy", ("venezuela", "venezuelan", "maduro"), (), ("boat strike", "boat strikes", "drug boat", "drug boats")),
    ("Iran", "World & Economy", ("iran", "iranian", "iranians"), (), ()),
    ("Russia / Ukraine", "World & Economy", ("russia", "russian", "putin", "ukraine", "ukrainian", "zelensky", "zelenskyy"), (), ()),
    ("China", "World & Economy", ("china", "chinese", "ccp"), (), ()),
    ("Canada / Greenland", "World & Economy", ("canada", "canadian", "canadians", "carney", "greenland"), (), ("51st state",)),
    ("Tariffs", "World & Economy", (), ("tariff",), ()),
    ("Gold / Silver / Crypto", "World & Economy", ("gold", "silver", "bitcoin", "btc", "crypto"), (), ()),
    ("AI / Data Centers", "World & Economy", ("ai", "llm", "chatgpt", "openai", "datacenter", "datacenters"), (), ("data center", "data centers")),
    ("Flock Cameras / Surveillance", "World & Economy", ("flock", "palantir", "surveillance"), (), ("digital id",)),
]

# Broad catchphrase buckets: scanned so catchphrase trolls (e.g. "GEOTUS" in 90% of comments) are still
# caught, but not shown in the Pulse.
GENERIC_TERMS: list[tuple[str, str, tuple[str, ...], tuple[str, ...], tuple[str, ...]]] = [
    ("Trump / GEOTUS", "_generic", ("trump", "trumps", "geotus"), (), ()),
    ("MAGA", "_generic", ("maga", "magas"), (), ()),
    ("Democrats", "_generic", ("dem", "dems", "democrat", "democrats", "democratic"), (), ()),
    ("Leftists / Commies", "_generic", ("leftist", "leftists", "libtard", "libtards", "commie", "commies", "communist", "communists", "communism"), (), ()),
]
GENERIC_TOPIC_NAMES = {t[0] for t in GENERIC_TERMS} | {"Kek / Based", "Winning / 4D Chess", "Pedes / Frens"}

# Word -> [term] lookups (lowercase words, case-sensitive words, stems, phrases), rebuilt by
# register_narrative_terms() once auto-discovered stories are known.
_EXACT_WORD_TO_TERMS: dict[str, list[str]] = defaultdict(list)
_CASE_WORD_TO_TERMS: dict[str, list[str]] = defaultdict(list)
_STEM_TERMS: list[tuple[str, str]] = []
_STEM_BY_P2: dict[str, list[tuple[str, str]]] = defaultdict(list)
_PHRASE_TERMS: list[tuple[str, str]] = []
_PHRASE_TO_TERMS: dict[str, list[str]] = defaultdict(list)
_PHRASE_RE: re.Pattern | None = None


def register_narrative_terms(terms: list[tuple[str, str, tuple[str, ...], tuple[str, ...], tuple[str, ...]]]) -> None:
    global _PHRASE_RE
    _EXACT_WORD_TO_TERMS.clear()
    _CASE_WORD_TO_TERMS.clear()
    _STEM_TERMS.clear()
    _STEM_BY_P2.clear()
    _PHRASE_TERMS.clear()
    _PHRASE_TO_TERMS.clear()
    for tname, _, exacts, stems, phrases in terms:
        for w in exacts:
            parts = w.translate(_NON_ALNUM_TRANS).split()
            if len(parts) > 1:
                # Text is split on punctuation before matching, so "AR-15" arrives as "ar 15":
                # match such words as phrases (plus a plural: "AR-15s").
                ph = " ".join(parts).lower()
                _PHRASE_TERMS.append((ph, tname))
                if ph[-1].isdigit():
                    _PHRASE_TERMS.append((ph + "s", tname))
            elif w != w.lower():
                _CASE_WORD_TO_TERMS[w].append(tname)
            else:
                _EXACT_WORD_TO_TERMS[w].append(tname)
        for st in stems:
            _STEM_TERMS.append((st, tname))
            _STEM_BY_P2[st[:2]].append((st, tname))
        for ph in phrases:
            clean_ph = " ".join(ph.translate(_NON_ALNUM_TRANS).split()).lower()
            if clean_ph:
                _PHRASE_TERMS.append((clean_ph, tname))
    for ph, tname in _PHRASE_TERMS:
        if tname not in _PHRASE_TO_TERMS[ph]:
            _PHRASE_TO_TERMS[ph].append(tname)
    # Propagate sub-phrases so a single longest-first regex matches identically to scanning every phrase
    all_phs = sorted(_PHRASE_TO_TERMS.keys(), key=len, reverse=True)
    for i, big in enumerate(all_phs):
        padded_big = " " + big + " "
        for small in all_phs[i + 1 :]:
            if (" " + small + " ") in padded_big:
                for tn in _PHRASE_TO_TERMS[small]:
                    if tn not in _PHRASE_TO_TERMS[big]:
                        _PHRASE_TO_TERMS[big].append(tn)
    _PHRASE_RE = re.compile(r"(?<= )(?:" + "|".join(re.escape(p) for p in all_phs) + r")(?= )") if all_phs else None


register_narrative_terms(NARRATIVE_TERMS + GENERIC_TERMS)


def _guess_timezone(hours_24: list[int], entropy: float, sleep_gap: int) -> tuple[str, int | None, float]:
    """Estimate user's likely timezone from their 7-hour minimum-activity sleep trough.
    Assumes human sleep midpoint is ~04:00 local time.
    Returns (label, utc_offset, trough_ratio) where trough_ratio = quietest-7h avg / overall avg.
    Only labels '24/7' if there is genuinely NO discernible sleep dip (trough_ratio >= 0.58 & entropy >= 0.965).
    """
    tot = sum(hours_24)
    if tot < 30:
        return ("", None, 0.0)
    # Circular 7-hour minimum window
    best_start = 0
    best_sum = 10**12
    for start in range(24):
        s = sum(hours_24[(start + k) % 24] for k in range(7))
        if s < best_sum:
            best_sum = s
            best_start = start
    avg_hr = tot / 24.0
    trough_ratio = round((best_sum / 7.0) / max(0.001, avg_hr), 3)
    if trough_ratio >= 0.58 and entropy >= 0.965 and tot >= 200:
        return ("24/7", None, trough_ratio)
    trough_mid_utc = (best_start + 3) % 24
    # Local 04:00 == trough_mid_utc + offset  => offset = 4 - trough_mid_utc (wrapped to -11..+12)
    offset = ((4 - trough_mid_utc + 11) % 24) - 11
    sign = "+" if offset >= 0 else ""
    return (f"GMT{sign}{offset}", offset, trough_ratio)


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
) -> set[str]:
    """Fast exact-word + stem + multi-word phrase matcher (avoids false substring hits).
    Returns the set of matched term names."""
    spaced = text.translate(_NON_ALNUM_TRANS)
    clean = spaced.lower()
    tokens = set(clean.split())
    hits: set[str] = set()
    if _CASE_WORD_TO_TERMS:
        for tok in set(spaced.split()):
            matched = _CASE_WORD_TO_TERMS.get(tok)
            if matched:
                hits.update(matched)
    for tok in tokens:
        matched = _EXACT_WORD_TO_TERMS.get(tok)
        if matched:
            hits.update(matched)
        if len(tok) >= 5:
            cand = _STEM_BY_P2.get(tok[:2])
            if cand:
                for st, tname in cand:
                    if tok.startswith(st):
                        hits.add(tname)
    if _PHRASE_RE is not None:
        padded = " " + " ".join(clean.split()) + " "
        for ph in _PHRASE_RE.findall(padded):
            hits.update(_PHRASE_TO_TERMS[ph])
    for tname in hits:
        term_weekly[tname][wk] += 1
        term_daily[tname][day] += 1
        if author and author != "[unknown]":
            if term_authors is not None:
                term_authors[tname][author] += 1
            if author_topics is not None:
                author_topics[author][tname] += 1
    return hits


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
    return f"{h & 0x1FF:03x}"  # '000'..'1ff': 512 buckets so one drawer lookup fetches ~1/512 of the data


_DAY_CACHE: dict[int, str] = {}
_WEEK_CACHE: dict[int, str] = {}


def _day_str(ms: int) -> str:
    k = ms // 86_400_000
    s = _DAY_CACHE.get(k)
    if s is None:
        s = datetime.fromtimestamp(k * 86400, tz=timezone.utc).strftime("%Y-%m-%d")
        _DAY_CACHE[k] = s
    return s


def _week_str(ms: int) -> str:
    k = ms // 86_400_000
    s = _WEEK_CACHE.get(k)
    if s is None:
        iso_y, iso_w, _ = datetime.fromtimestamp(k * 86400, tz=timezone.utc).isocalendar()
        s = f"{iso_y}-W{iso_w:02d}"
        _WEEK_CACHE[k] = s
    return s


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
            day = _day_str(r[7])
            week = _week_str(r[7])
            month = day[:7]
            days_set.add(day)
            weeks_set.add(week)

            link = r[5] or ""
            domain = (r[4] or "").strip()
            x_handle = extract_x_handle(link)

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
                "first_sticky_ms": first_sticky_ms,
                "last_sticky_ms": last_sticky_ms,
                "sticky_obs": sticky_obs,
                "eng_ratio": round(peak_score / max(1, peak_comments), 1),
            }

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
    # Stage 2: API privileges, co-sticky & sticky score trajectories
    # ------------------------------------------------------------------
    def compute_privileges_and_jumps(self) -> None:
        print("  [2/6] Computing mod/pro flags, co-stickies & sticky score trajectories...")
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
            WHERE post_id IN (SELECT DISTINCT post_id FROM post_snapshots WHERE is_stickied = 1)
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
        a_mod_sticky_cmts: Counter[str] = Counter()
        a_mod_first_cmts: Counter[str] = Counter()
        a_first_day: dict[str, str] = {}
        a_last_day: dict[str, str] = {}
        a_last_ms: dict[str, int] = {}
        a_ts: dict[str, list[int]] = defaultdict(list)
        a_zero_cmts: Counter[str] = Counter()
        a_edited: Counter[str] = Counter()
        edit_totals = [0, 0, 0, 0]  # [edited, edited_rem, unedited, unedited_rem]
        cmt_reply_cnt: Counter[int] = Counter()
        low_score_cmts: dict[int, tuple] = {}  # cid -> (score, cms, pid, author, text) for score <= 1 surviving cmts
        term_post_cmts: Counter[str] = Counter()
        term_post_score: Counter[str] = Counter()
        term_post_cnt: Counter[str] = Counter()
        dataset_end_ms = 0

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

        # Auto-discover this archive's news stories from post titles, then scan for them alongside the
        # curated terms. Stories covered by a curated term (e.g. Massie) are skipped.
        curated_words = {w.lower() for t in NARRATIVE_TERMS for w in t[2]} | {
            ph for t in NARRATIVE_TERMS for ph in t[4]
        }
        self.stories = discover_stories(self.posts, known_words=curated_words)
        self.pulse_terms = list(NARRATIVE_TERMS) + [
            (st["label"], "Stories", st["names"], (), st["phrases"]) for st in self.stories
        ]
        register_narrative_terms(self.pulse_terms + GENERIC_TERMS)
        print(f"        {len(self.stories)} auto-discovered stories")
        term_heads: dict[str, list[tuple[int, int]]] = defaultdict(list)  # top-scoring matching titles

        post_authors_set: set[str] = set()
        for p in self.posts.values():
            a = p["author"]
            if a and a != "[unknown]":
                post_authors_set.add(a)
            d = p["day"]
            wk = p["week"]
            pms = p["created_ms"]
            if pms > dataset_end_ms:
                dataset_end_ms = pms
            a_hours[a][_utc_hour(pms)] += 1
            a_days[a].add(d)
            a_weeks[a][wk] += 1
            a_ts[a].append(pms)
            if a not in a_first_day or d < a_first_day[a]:
                a_first_day[a] = d
            if a not in a_last_day or d > a_last_day[a]:
                a_last_day[a] = d
            if a not in a_last_ms or pms > a_last_ms[a]:
                a_last_ms[a] = pms
            # Scan post title for narrative terms
            title = p["title"]
            if title:
                week_text_items[wk] += 1
                day_text_items[d] += 1
                psc = max(1, p.get("peak_score") or 0)
                pcm = max(0, p.get("peak_comments") or 0)
                for tn in _scan_narrative_text(title, wk, d, term_weekly, term_daily, a, term_authors, None):
                    term_post_score[tn] += psc
                    term_post_cmts[tn] += pcm
                    term_post_cnt[tn] += 1
                    hp = term_heads[tn]
                    item = (p["peak_score"] or 0, p["id"])
                    if len(hp) < 6:
                        heapq.heappush(hp, item)
                    elif item > hp[0]:
                        heapq.heapreplace(hp, item)

        for r in self.conn.execute(
            """
            SELECT id, post_id, author, score, created_ms,
                   comment_parent_id, COALESCE(is_removed, 0), COALESCE(is_deleted, 0),
                   removal_source, raw_content, COALESCE(is_edited, 0)
            FROM comments
            WHERE created_ms IS NOT NULL AND created_ms > 0
            """
        ):
            cid, pid, author, score, cms, parent_id, is_rem, is_del, rem_src, raw_text, c_edited = r
            author = author or "[unknown]"
            score = score or 0
            if cms > dataset_end_ms:
                dataset_end_ms = cms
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
                a_ts[author].append(cms)
            day_hours[day][hr] += 1
            day_author_cmts[day][author] += 1

            week_cmts[week] += 1
            week_cmt_score_sum[week] += score

            a_cmts[author] += 1
            a_karma[author] += score
            if parent_id and parent_id > 0:
                cmt_reply_cnt[parent_id] += 1
            if not is_rem and not is_del and score <= 0:
                a_zero_cmts[author] += 1
            if c_edited:
                a_edited[author] += 1
                edit_totals[0] += 1
                if is_rem:
                    edit_totals[1] += 1
            else:
                edit_totals[2] += 1
                if is_rem:
                    edit_totals[3] += 1
            a_threads[author].add(pid)
            a_days[author].add(day)
            a_weeks[author][week] += 1
            a_hours[author][hr] += 1
            if author not in a_first_day or day < a_first_day[author]:
                a_first_day[author] = day
            if author not in a_last_day or day > a_last_day[author]:
                a_last_day[author] = day
            if author not in a_last_ms or cms > a_last_ms[author]:
                a_last_ms[author] = cms

            # Maintain top-10 upvoted non-empty comments per author + narrative & length scan
            if raw_text and not is_rem:
                week_text_items[week] += 1
                day_text_items[day] += 1
                a_cmt_len_sum[author] += len(raw_text)
                a_cmt_len_cnt[author] += 1
                _scan_narrative_text(raw_text, week, day, term_weekly, term_daily, author, term_authors, author_topics)

                # Candidate pool for ratioed/dogpiled comments (downvoted to 0-1 pt; joined with reply count after scan)
                if score <= 1 and len(raw_text) >= 15:
                    low_score_cmts[cid] = (score, cms, pid, author, _trunc(raw_text, 360))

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

        # Build top 150 ratioed/dogpiled comments (score <= 1 with >= 4 direct replies)
        ratioed_cmts: list[tuple] = []
        for cid, (sc, cms, pid, auth, txt) in low_score_cmts.items():
            rc = cmt_reply_cnt.get(cid, 0)
            if rc >= 4:
                ratioed_cmts.append((rc, -sc, cms, cid, pid, auth, sc, txt))
        ratioed_cmts.sort(reverse=True)
        ratioed_cmts = ratioed_cmts[:150]
        low_score_cmts.clear()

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
            "a_mod_sticky_cmts": a_mod_sticky_cmts,
            "a_mod_first_cmts": a_mod_first_cmts,
            "a_first_day": a_first_day,
            "a_last_day": a_last_day,
            "a_last_ms": a_last_ms,
            "a_ts": a_ts,
            "a_zero_cmts": a_zero_cmts,
            "a_edited": a_edited,
            "edit_totals": edit_totals,
            "ratioed_cmts": ratioed_cmts,
            "term_post_cmts": term_post_cmts,
            "term_post_score": term_post_score,
            "term_post_cnt": term_post_cnt,
            "dataset_end_ms": dataset_end_ms,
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
            "term_heads": term_heads,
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
    # Clock & batch signals (exact timestamps; immune to hourly snapshot cadence)
    # ------------------------------------------------------------------
    def compute_clock_signals(self, precollected_ts: dict[str, list[int]] | None = None) -> dict[str, dict[str, float]]:
        """Per-author scheduling fingerprints from exact post/comment timestamps.

        clock_cons  : mean leave-one-out cosine between each busy day's 24h histogram and the rest
                      (1.0 = identical hours every day)
        sched_match : share of the account's usual hours whose count on a given day exactly
                      equals its usual count (a scheduler repeats the same per-hour counts)
        burst       : Goh-Barabasi burstiness of gaps <=6h (-1 periodic, 0 random, >0 bursty)
        batch_posts : consecutive posts (different links) submitted <15s apart
        batch_1s    : the same but <1s apart (faster than a person can submit)
        batch_media : share of <15s batch posts that are image uploads
        """
        H, D = 3_600_000, 86_400_000
        if precollected_ts is not None:
            ts = precollected_ts
        else:
            ts = defaultdict(list)
            for a, ms in self.conn.execute("SELECT author, created_ms FROM comments WHERE author <> '' AND created_ms > 0"):
                ts[a].append(ms)
            for p in self.posts.values():
                ts[p["author"]].append(p["created_ms"])
        a_posts: dict[str, list[tuple[int, str, bool]]] = defaultdict(list)
        for p in self.posts.values():
            dom = (p["domain"] or "").lower()
            is_media = (not dom) or dom.startswith("media.") or dom in ("i.imgur.com", "imgur.com")
            a_posts[p["author"]].append((p["created_ms"], p["link"] or str(p["id"]), is_media))

        def _cos(u: list[int], v: list[int]) -> float:
            nu = math.sqrt(sum(i * i for i in u))
            nv = math.sqrt(sum(i * i for i in v))
            return sum(i * j for i, j in zip(u, v)) / (nu * nv) if nu and nv else 0.0

        out: dict[str, dict[str, float]] = {}
        for a, t in ts.items():
            sig = {"clock_cons": 0.0, "sched_match": 0.0, "sched_hours": 0, "burst": 0.0, "busy_days": 0,
                   "batch_posts": 0, "batch_1s": 0, "batch_media": 0.0}
            if len(t) >= 150:
                t.sort()
                prof = [0] * 24
                dv: dict[int, list[int]] = defaultdict(lambda: [0] * 24)
                for x in t:
                    h = (x // H) % 24
                    prof[h] += 1
                    dv[x // D][h] += 1
                busy = [d for d, v in dv.items() if sum(v) >= 6]
                sig["busy_days"] = len(busy)
                if len(busy) >= 7:
                    sig["clock_cons"] = sum(_cos(dv[d], [p - q for p, q in zip(prof, dv[d])]) for d in busy) / len(busy)
                    modal = [Counter(dv[d][h] for d in busy).most_common(1)[0][0] for h in range(24)]
                    sched = [h for h in range(24) if modal[h] > 0]
                    if sched:
                        sig["sched_hours"] = len(sched)
                        sig["sched_match"] = sum(
                            sum(1 for h in sched if dv[d][h] == modal[h]) / len(sched) for d in busy
                        ) / len(busy)
                    gaps = [(b - c) for c, b in zip(t, t[1:]) if 0 < (b - c) <= 6 * H]
                    if len(gaps) >= 50:
                        mu = sum(gaps) / len(gaps)
                        sd = math.sqrt(sum((g - mu) ** 2 for g in gaps) / len(gaps))
                        sig["burst"] = (sd - mu) / (sd + mu) if (sd + mu) else 0.0
            pl = sorted(a_posts.get(a, []))
            if len(pl) >= 30:
                b15 = b1 = bm = 0
                fast: list[int] = []
                for (t0, l0, _m0), (t1, l1, m1) in zip(pl, pl[1:]):
                    if l0 == l1:
                        continue
                    dt = t1 - t0
                    if dt < 15_000:
                        b15 += 1
                        fast.append(dt)
                        bm += 1 if m1 else 0
                        if dt < 1_000:
                            b1 += 1
                sig["batch_posts"], sig["batch_1s"] = b15, b1
                sig["batch_media"] = bm / b15 if b15 else 0.0
                if len(fast) >= 20:
                    fast.sort()
                    sig["batch_med_s"] = fast[len(fast) // 2] / 1000.0
                    sig["batch_iqr_s"] = (fast[3 * len(fast) // 4] - fast[len(fast) // 4]) / 1000.0
            out[a] = sig
        return out

    # ------------------------------------------------------------------
    # Stage 5: Nuanced Author Profiling & Top-Comment Bucket Generation
    # ------------------------------------------------------------------
    def build_author_profiles(self, cdata: dict[str, Any]) -> list[dict[str, Any]]:
        print("  [5/6] Scoring author profiles (modpet, bot, shill, troll, burner, power) & top comments...")
        clock_sig = self.compute_clock_signals(cdata.get("a_ts"))
        cdata.pop("a_ts", None)  # free ~2.3M timestamp ints immediately
        site_sticky_rate = sum(1 for p in self.posts.values() if p["is_stickied"]) / max(1, len(self.posts))
        a_posts: Counter[str] = Counter()
        a_stickies: Counter[str] = Counter()
        a_removed_posts: Counter[str] = Counter()
        a_sticky_scores: dict[str, list[int]] = defaultdict(list)
        a_nonsticky_scores: dict[str, list[int]] = defaultdict(list)
        a_lifts: dict[str, list[float]] = defaultdict(list)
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
        a_mod_sticky = cdata["a_mod_sticky_cmts"]
        a_mod_first = cdata["a_mod_first_cmts"]
        a_first_day = cdata["a_first_day"]
        a_last_day = cdata["a_last_day"]
        a_last_ms = cdata.get("a_last_ms", {})
        a_zero_cmts = cdata.get("a_zero_cmts", Counter())
        a_edited = cdata.get("a_edited", Counter())
        dataset_end_ms = cdata.get("dataset_end_ms", 0)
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
                posts_n < 2
                and cmts_n < 5
                and stickies_n == 0
                and a not in self.api_mods
                and a not in self.api_admins
                and a not in self.api_pros
                and a_removed[a] < 3
            ):
                continue

            active_days = max(1, len(a_days[a]))
            cmts_per_day = round(cmts_n / active_days, 1)
            actions_per_day = round(total_actions / active_days, 1)
            first_day = a_first_day.get(a, self.dataset_start_day)
            last_day = a_last_day.get(a, self.dataset_end_day)
            lifespan_days = max(1, _days_between(first_day, last_day) + 1)
            gone_days = max(0, _days_between(last_day, self.dataset_end_day))
            last_ms = a_last_ms.get(a, 0)
            gone_hours = max(0, int((dataset_end_ms - last_ms) // 3_600_000)) if (dataset_end_ms and last_ms) else gone_days * 24
            surv_cmts = max(0, cmts_n - a_removed[a])
            zero_pct = round(100.0 * a_zero_cmts[a] / surv_cmts, 1) if surv_cmts >= 15 else None
            edit_pct = round(100.0 * a_edited[a] / max(1, cmts_n), 1) if cmts_n >= 10 else 0.0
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

            # A nuke is scored.co's "removed upon the user being banned": if the newest comments are
            # nuked the account is banned now, however recently it posted. (Temp-banned users who came
            # back have clean newest comments and are unaffected.)
            def _is_nuke(x: tuple) -> bool:
                return bool(x[1]) and "nuke" in (x[3] or "").lower()

            recent_nukes = sum(1 for x in tail[:5] if _is_nuke(x))
            nuked_now = recent_nukes >= 2 and any(_is_nuke(x) for x in tail[:2])
            if not nuked_now and nuke_n >= 3 and any(_is_nuke(x) for x in tail):
                # Nuked, and every comment since then was also removed (e.g. auto-filtered on arrival)
                newest_nuke = next(i for i, x in enumerate(tail) if _is_nuke(x))
                nuked_now = all(x[1] for x in tail[:newest_nuke])
            if nuked_now:
                end_state = "banned"
            elif gone_days < 15:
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

            rem_reasons: list[str] = []
            # Topic-obsessed shill & catchphrase troll check (relative lift over corpus baseline!)
            # Specific topics: >=20 hits, >=10% of comments, AND >=10x site-wide baseline rate (catches 'civil war' / 'Israel' / 'Russia' shills)
            # Generic topics (Trump/GEOTUS, MAGA, Democrats): >=50 hits AND >=55% of comments (catches obsessive catchphrase trolls like 94% 'geotus')
            is_catchphrase_troll = False
            a_top_t = cdata["author_topics"].get(a)
            if a_top_t and cmts_n >= 60:
                tot_corpus_items = max(1, sum(cdata["week_text_items"].values()))
                GENERIC_TOPICS = GENERIC_TOPIC_NAMES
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

            # Timezone guess, trough flatness, 10h shift concentration, and average comment length
            tz_label, _, trough_ratio = _guess_timezone(hrs, entropy, max_sleep_gap)
            shift_pct, shift_start_h = _max_10h_concentration(hrs)
            c_len_cnt = cdata["a_cmt_len_cnt"].get(a, 0)
            avg_cmt_len = round(cdata["a_cmt_len_sum"].get(a, 0) / c_len_cnt, 1) if c_len_cnt >= 20 else None

            # --- Selective, Informative Bot / Automation Score (0..100) ---
            # Requires genuine mechanical signals; circadian flatness is weighted modestly and requires no sleep dip!
            bot_score = 0
            bot_reasons: list[str] = []

            # 1. Circadian flatness (only when quietest 7h window is >=52% of average — truly no sleep dip!)
            if total_actions >= 200 and active_days >= 7:
                if trough_ratio >= 0.62 and entropy >= 0.97:
                    bot_score += 24
                    bot_reasons.append(f"flat 24/7 clock (trough {int(round(trough_ratio*100))}% of avg, entropy {entropy})")
                elif trough_ratio >= 0.52 and entropy >= 0.955:
                    bot_score += 14
                    bot_reasons.append(f"weak sleep trough ({int(round(trough_ratio*100))}% of avg, entropy {entropy})")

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

            # 2. Clockwork schedule: the same hours (and the same per-hour counts) every day, without human bursts
            cs = clock_sig.get(a, {})
            c_cons, c_sched, c_burst = cs.get("clock_cons", 0.0), cs.get("sched_match", 0.0), cs.get("burst", 0.0)
            if cs.get("busy_days", 0) >= 14 and cs.get("sched_hours", 0) >= 6 and c_sched >= 0.5 and c_cons >= 0.7:
                bot_score += 45
                bot_reasons.append(
                    f"runs on a fixed schedule: same per-hour counts on {int(round(c_sched*100))}% of days "
                    f"across {cs['sched_hours']}h/day (clock consistency {int(round(c_cons*100))}%)"
                )
                if c_burst <= 0.0:
                    bot_score += 15
                    bot_reasons.append(f"evenly spaced actions, no human bursts (burstiness {c_burst:+.2f})")
            elif cs.get("busy_days", 0) >= 21 and c_cons >= 0.72 and c_burst <= 0.05:
                bot_score += 26
                bot_reasons.append(
                    f"metronome clock: {int(round(c_cons*100))}% day-to-day hour consistency with no human bursts (burstiness {c_burst:+.2f})"
                )
            elif cs.get("busy_days", 0) >= 21 and c_cons >= 0.68 and c_burst <= 0.15:
                bot_score += 12
                bot_reasons.append(f"highly regular daily clock ({int(round(c_cons*100))}% consistency, burstiness {c_burst:+.2f})")

            # 2b. Batch posting: distinct links submitted seconds apart
            b15, b1, bmed = cs.get("batch_posts", 0), cs.get("batch_1s", 0), cs.get("batch_media", 0.0)
            if b1 >= 20:
                bot_score += 55
                bot_reasons.append(f"{b1} posts submitted <1s after the previous one (scripted submission)")
            elif b15 >= 50 and b15 >= 0.08 * posts_n:
                # Distinct submissions a few seconds apart, over and over, with near-constant spacing are
                # scripted: a person picking files/links and typing titles can't hold a ~2s +/- 0.5s cadence.
                b_med, b_iqr = cs.get("batch_med_s"), cs.get("batch_iqr_s")
                what = "uploads" if bmed >= 0.5 else "link posts"
                pct = int(round(100 * b15 / max(1, posts_n)))
                if b_med is not None and b_med <= 5.0 and b_iqr is not None and b_iqr <= 2.0:
                    bot_score += 55
                    bot_reasons.append(
                        f"scripted batch posting: {b15} {what} ({pct}% of posts) fired {b_med:.1f}s apart (±{b_iqr / 2:.1f}s)"
                    )
                else:
                    # Scripted or not, firing off dozens of bursts of distinct posts seconds apart is
                    # machine-like output on its own.
                    bot_score += 58
                    bot_reasons.append(f"mechanical batch posting: {b15} {what} <15s apart ({pct}% of posts)")

            # 5. Extreme daily velocity combined with mechanical clock or copy-paste
            if cmts_per_day >= 65 and active_days >= 5 and (max_sleep_gap <= 3 or dup_pct >= 20):
                bot_score += 20
                bot_reasons.append(f"sustained {cmts_per_day} cmts/day")

            bot_score = min(100, bot_score)

            # --- Many Removals / Moderation Target Signal (0..100) ---
            rem_score = 0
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
            # A burner is a short-lived burst: accounts active for months (e.g. since the archive began)
            # that later stop or get banned are walkaways/bans, not burners.
            if end_state in ("banned", "muzzled", "silent") and total_actions >= 60 and lifespan_days <= 60:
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

            # --- Nuanced Primary Tier + Multi-Tag Assignment ---
            # Veteran accounts (4y–6y+) require stronger evidence before flagging malfeasance!
            is_veteran = bool(joined and re.match(r"^[4-9]y$", str(joined).strip()))
            # Modpet = sticky favorite. Volume fixtures (120+ stickies), near-guaranteed stickies (30%+),
            # or a sticky rate significantly above the site rate (binomial z >= 3.1, ~p < 0.001, and >= 1.4x).
            # (Repost-race favoritism is added in build.py once the race analysis has run.)
            sp = site_sticky_rate
            sticky_z = (stickies_n - posts_n * sp) / math.sqrt(max(1e-9, posts_n * sp * (1 - sp))) if posts_n else 0.0
            sticky_x = (stickies_n / posts_n) / sp if posts_n and sp else 0.0
            is_modpet = (
                (stickies_n >= 120 and costicky >= 3)
                or (stickies_n >= 15 and sticky_pct >= 30.0)
                or (stickies_n >= 25 and sticky_z >= 3.1 and sticky_x >= 1.4)
            )
            is_bot = bot_score >= (56 if is_veteran else 42)
            is_shill = shill_score >= (68 if is_veteran else 55)
            is_troll = (
                is_catchphrase_troll
                or (end_state == "banned" and (rem_n >= (30 if is_veteran else 20) or nuke_n >= 12))
                or (rem_score >= (78 if is_veteran else 68) and stickies_n < 5)
            )
            is_burner = burner_score >= (68 if is_veteran else 55)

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
            elif is_troll:
                tier = "troll"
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
                    ("bot", is_bot),
                    ("shill", is_shill),
                    ("troll", is_troll),
                    ("burner", is_burner),
                ):
                    if cond and t_lbl != tier and len(extra_tags) < 2:
                        extra_tags.append(t_lbl)

            self.priv_map[a] = tier

            power_score = 0
            power_reasons: list[str] = []
            if tier == "modpet":
                power_score += 45
                power_reasons.append(f"modpet: {stickies_n} stickies ({sticky_pct}%, {sticky_x:.1f}× site rate)")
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
                "gone_hours": gone_hours,
                "zero_pct": zero_pct,
                "edit_pct": edit_pct,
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
                "dup_pct": dup_pct,
                "repeat_text": rep_sample[1] if rep_sample else "",
                "repeat_count": rep_sample[0] if rep_sample else 0,
                "removed": rem_n,
                "nuked": nuke_n,
                "filter_rem": a_filter_rem[a],
                "rem_rate": rem_rate,
                "rem_score": rem_score,
                "rem_reasons": rem_reasons,
                "shill_score": shill_score,
                "shill_target": shill_target,
                "shill_reasons": shill_reasons,
                "mod_sticky_cmts": a_mod_sticky[a],
                "mod_first_cmts": a_mod_first[a],
                "joined": joined,
                "account_created_ms": u.get("created_ms"),
                "site_post_karma": u.get("post_score"),
                "site_cmt_karma": u.get("comment_score"),
                "sticky_z": round(sticky_z, 1),
                "sticky_x": round(sticky_x, 2),
                "bot_score": bot_score,
                "bot_reasons": bot_reasons,
                "clock_cons": round(c_cons * 100),
                "sched_match": round(c_sched * 100),
                "burst": round(c_burst * 100),
                "batch_posts": b15,
                "batch_1s": b1,
                "burner_score": burner_score,
                "burner_rank": burner_rank,
                "burner_reasons": burner_reasons,
                "power_score": power_score,
                "power_reasons": power_reasons,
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

        for lst in cdata["day_notable_removals"].values():
            for r in lst:
                r["tier"] = self.priv_map.get(r["author"], "regular")

        profiles.sort(
            key=lambda x: (
                max(x["bot_score"], x["burner_score"], x["shill_score"], x["rem_score"], x["power_score"]),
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
            failed_stickies = [
                p for p in stickies
                if p["peak_score"] < max(80, self.day_hireg_median.get(day, 80) * 0.6)
            ]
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

            # Moderation intensity: nukes & manual removals relative to the day's volume
            raw_anom = (nukes + mod_rems * 1.5) / max(1.0, cmts_n / 1000.0)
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
                "raw_anom": raw_anom,
                "_stickies": stickies,
                "_failed_stickies": failed_stickies,
            }

        max_anom = max((m["raw_anom"] for m in raw_day_metrics.values()), default=1.0) or 1.0

        for day in all_days:
            m = raw_day_metrics[day]
            plist = day_posts.get(day, [])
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
                ("failed_sticky", m["_failed_stickies"]),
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
                            "is_stickied": p["is_stickied"],
                            "flags": [tag],
                        }
                    else:
                        if tag not in flagged_map[p["id"]]["flags"]:
                            flagged_map[p["id"]]["flags"].append(tag)

            flagged_posts = sorted(
                flagged_map.values(),
                key=lambda x: x["peak_score"],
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
                    or prof["tier"] in ("mod", "admin", "modpet", "bot", "shill", "troll")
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

            # Per-day Top 15 Posts by Score + Top 10 Most Discussed Posts (for Timespan Explorer jogging!)
            def _day_post_row(p: dict) -> dict:
                ttl_m = round((p["first_sticky_ms"] - p["created_ms"]) / 60_000.0, 1) if p["first_sticky_ms"] else None
                return {
                    "id": p["id"],
                    "uuid": p["uuid"],
                    "day": day,
                    "month": day[:7],
                    "title": _trunc(p["title"], 120),
                    "author": p["author"],
                    "tier": self.priv_map.get(p["author"], "regular"),
                    "domain": p["domain"],
                    "x_handle": p["x_handle"],
                    "peak_score": p["peak_score"],
                    "peak_comments": p["peak_comments"],
                    "is_stickied": p["is_stickied"],
                    "lift": p["lift"],
                    "ttl_min": ttl_m,
                }

            day_top_posts = [_day_post_row(p) for p in sorted(plist, key=lambda x: x["peak_score"], reverse=True)[:15]]
            day_most_discussed = [_day_post_row(p) for p in sorted(plist, key=lambda x: x["peak_comments"], reverse=True)[:10]]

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
                "top_posts": day_top_posts,
                "most_discussed": day_most_discussed,
                "stickies": sticky_items,
                "top_comments": day_top_comments_list,
                "flagged_posts": flagged_posts,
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
                    "gone_days": prof["gone_days"] if prof else 0,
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
        failed_stickies_all = sorted(
            [
                p for p in all_posts_list
                if p["is_stickied"] and p["peak_score"] < max(80, self.day_hireg_median.get(p["day"], 80) * 0.6)
            ],
            key=lambda p: p["peak_score"],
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
        story_meta = {st["label"]: st for st in getattr(self, "stories", [])}
        n_days = len(all_days)
        for t_name, t_cat, _, _, _ in getattr(self, "pulse_terms", NARRATIVE_TERMS):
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
            # Surge: share of text over the last 14 days vs the 8 weeks before that.
            surge = None
            recent_hits = sum(d_counts[max(0, n_days - 14):])
            if n_days >= 28:
                r_items = sum(day_totals[n_days - 14:])
                b_lo = max(0, n_days - 70)
                b_hits = sum(d_counts[b_lo:n_days - 14])
                b_items = max(1, sum(day_totals[b_lo:n_days - 14]))
                r_rate = recent_hits / max(1, r_items)
                b_rate = (b_hits + 1) / b_items  # +1 smooths brand-new terms
                surge = round(r_rate / b_rate, 1)
            heads = []
            for sc, pid in sorted(cdata["term_heads"].get(t_name, []), reverse=True):
                pp = self.posts.get(pid)
                if pp:
                    heads.append(
                        {"id": pid, "uuid": pp["uuid"], "month": pp["month"], "day": pp["day"],
                         "title": _trunc(pp["title"], 140), "score": sc, "author": pp["author"],
                         "tier": self.priv_map.get(pp["author"], "regular")}
                    )
            sm = story_meta.get(t_name) if t_cat == "Stories" else None
            tcm = cdata.get("term_post_cmts", Counter()).get(t_name, 0)
            tsc = cdata.get("term_post_score", Counter()).get(t_name, 0)
            tpc = cdata.get("term_post_cnt", Counter()).get(t_name, 0)
            t_ratio = round(100.0 * tcm / max(1, tsc), 1) if tpc >= 5 and tsc >= 50 else None
            narrative_rows.append(
                {
                    "term": t_name,
                    "category": t_cat,
                    "surge": surge,
                    "recent_hits": recent_hits,
                    "cmts_per_100pts": t_ratio,
                    "post_cnt": tpc,
                    "headlines": heads,
                    "matches": (list(sm["phrases"]) + list(sm["names"])) if sm else None,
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
                "gone_hours": a.get("gone_hours", a["gone_days"] * 24),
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
                "removed": a["removed"],
                "nuked": a["nuked"],
                "tags": a["tags"],
                "bot_score": a["bot_score"],
                "sleep_gap": a["sleep_gap"],
                "hours_24": a["hours_24"],
                "weekly": a["weekly"],
                "burner_reasons": a["burner_reasons"][:1],
            }

        # Auto-annotate top volume/nuke spike days on the Overview daily chart with that day's standout story
        spike_notes: dict[str, str] = {}
        if len(calendar_days) >= 14:
            day_idx_map = {d["day"]: i for i, d in enumerate(calendar_days)}
            # Score each day's spike intensity vs 14-day local median
            c_vals = [d["comments"] for d in calendar_days]
            n_vals = [d["nukes"] for d in calendar_days]
            scored_days = []
            for i, d in enumerate(calendar_days):
                lo, hi = max(0, i - 7), min(len(calendar_days), i + 8)
                med_c = _median(c_vals[lo:hi]) or 1.0
                med_n = max(20.0, _median(n_vals[lo:hi]) or 20.0)
                c_ratio = d["comments"] / max(1.0, med_c)
                n_ratio = d["nukes"] / med_n
                score = max(c_ratio, 0.85 * n_ratio)
                if c_ratio >= 1.28 or (n_ratio >= 2.6 and d["nukes"] >= 140):
                    scored_days.append((score, i, d["day"], n_ratio > c_ratio))
            scored_days.sort(reverse=True)
            picked_idx: list[int] = []
            for _sc, idx, day_s, is_nuke_spike in scored_days:
                if any(abs(idx - pi) < 10 for pi in picked_idx):
                    continue
                if "2026-11-02" <= day_s <= "2026-11-06":
                    spike_notes[day_s] = "Election Week"
                    picked_idx.append(idx)
                else:
                    # Find strongest peaking Story (or fallback term) on that day
                    best_lbl = None
                    best_z = 0.0
                    for nr in narrative_rows:
                        dc = nr["day_counts"]
                        if idx >= len(dc) or dc[idx] < 15:
                            continue
                        avg_d = max(1.0, nr["total"] / max(1, len(dc)))
                        z = dc[idx] / avg_d * (1.6 if nr["category"] == "Stories" else 1.0)
                        if z > best_z:
                            best_z = z
                            best_lbl = nr["term"]
                    if best_lbl:
                        lbl = best_lbl[:18] + ("…" if len(best_lbl) > 18 else "")
                        spike_notes[day_s] = f"{lbl} (nukes)" if is_nuke_spike else lbl
                        picked_idx.append(idx)
                if len(picked_idx) >= 7:
                    break

        # Ratioed / dogpiled comments (0-1 pt with heaviest reply storms) & sitewide edit stats for Comments Hub
        controversial_comments = [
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
                "replies": rc,
                "text": txt,
            }
            for rc, _nsc, cms, cid, pid, auth, sc, txt in cdata.get("ratioed_cmts", [])[:120]
        ]
        et = cdata.get("edit_totals", [0, 0, 0, 0])
        top_editors = sorted(
            [a for a in all_profs if a["comments"] >= 40 and (a.get("edit_pct") or 0) >= 5.0],
            key=lambda a: (-a["edit_pct"], -a["comments"]),
        )[:40]
        edit_stats = {
            "edited": et[0],
            "edited_removed": et[1],
            "edited_rem_pct": round(100.0 * et[1] / max(1, et[0]), 2),
            "unedited": et[2],
            "unedited_removed": et[3],
            "unedited_rem_pct": round(100.0 * et[3] / max(1, et[2]), 2),
            "edit_rate_pct": round(100.0 * et[0] / max(1, et[0] + et[2]), 2),
            "top_editors": [
                {
                    "author": a["author"],
                    "tier": a["tier"],
                    "end_state": a["end_state"],
                    "gone_days": a["gone_days"],
                    "gone_hours": a.get("gone_hours", a["gone_days"] * 24),
                    "comments": a["comments"],
                    "edit_pct": a["edit_pct"],
                    "rem_rate": a["rem_rate"],
                }
                for a in top_editors
            ],
        }

        # Lean core.json for instant, ultra-low-bandwidth GitHub Pages boot
        core_manifest = {
            "generated_at": datetime.now(tz=timezone.utc).isoformat(),
            "date_range": {"start": all_days[0], "end": all_days[-1]},
            "weeks": self.all_weeks,
            "spike_notes": spike_notes,
            "totals": {
                "posts": len(self.posts),
                "comments": sum(d["comments"] for d in calendar_days),
                "stickies": sum(d["stickies"] for d in calendar_days),
                "removals": sum(d["removals"] for d in calendar_days),
                "nukes": sum(d["nukes"] for d in calendar_days),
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
                "bots_shills_count": sum(1 for a in all_profs if a["bot_score"] >= 35 or a["shill_score"] >= 25),
                "tier_counts": dict(tier_counts),
                "badge_counts": dict(badge_counts),
                "end_counts": dict(end_counts),
            },
            "months": all_months,
            "shards": shard_meta,
            "calendar": calendar_days,
            "vitality_weekly": vitality_weekly,
            "privilege_share": dict(priv_totals),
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
            "day_items": day_totals,  # titles + comments per day: lets the browser recompute surge for any window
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
            "failed_stickies": _index_list(failed_stickies_all),
        }
        comments_hub_payload = {
            "top_comments": top_comments_global,
            "controversial_comments": controversial_comments,
            "edit_stats": edit_stats,
        }
        ops_payload = {
            "moderators": mod_roster,
            "privilege_share": dict(priv_totals),
            "removal_sources": dict(global_rem_sources.most_common()),
            "removal_by_age": global_rem_age_list,
        }

        return {
            "core": core_manifest,
            "narratives": narratives_payload,
            "domains": domains_payload,
            "posts_hub": posts_hub_payload,
            "comments_hub": comments_hub_payload,
            "ops": ops_payload,
            "months": month_briefs,
            "days": day_dossiers,
            "author_top_buckets": self.author_top_buckets,
        }
