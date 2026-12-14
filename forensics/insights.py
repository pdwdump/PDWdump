"""Data-quality-aware insight builders for pdw3.

Everything here leans on fields the scrape captures reliably:
  * exact post/comment creation timestamps, authors, text and reply threading
  * comment removal_source (filter / moderator / nuke / user-deleted)
  * hourly post snapshots, used only in aggregate (medians across many posts)
  * the sticky flag, used only as a lower bound ("observed stickied")

Outputs (one JSON payload each):
  sticky     - value of a sticky, time-to-sticky, repost races, modpet ledger, concentration
  campaigns  - cross-account copy-paste scripts, campaigns, ban-evasion chains, generated names
  moderation - removal mix over time, reply-target removal rates, nuke events, removed threads
  dynamics   - score-by-age curves, thread lifespans, early-comment advantage, thread depth
  community  - cohort retention, voice concentration, reply networks
"""
from __future__ import annotations

import math
import time
import re
import statistics
from collections import Counter, defaultdict
from typing import Any

from .metrics import GENERIC_HOST_DOMAINS, _day_str, _trunc, _week_str, classify_media_bucket

HOUR_MS = 3_600_000
DAY_MS = 86_400_000

# Ages (hours) sampled on score curves. Snapshots are hourly, so finer is meaningless.
CURVE_AGES = [1, 2, 3, 4, 6, 8, 12, 18, 24]

REMOVED_SOURCES = {
    "moderator", "moderatorPending", "nuke", "nukePending",
    "communityFilter", "communityFilterPending", "spamFilterPending",
}
SOURCE_GROUP = {
    "communityFilter": "filter", "communityFilterPending": "filter", "spamFilterPending": "filter",
    "moderator": "mod", "moderatorPending": "mod",
    "nuke": "nuke", "nukePending": "nuke",
    "deleted": "deleted",
}

# scored.co assigns new accounts a random adjectiveNoun[digits] name (fondClam, needySmelt7).
GENERATED_NAME_RE = re.compile(r"^[a-z]{3,}[A-Z][a-z]{2,}\d{0,3}$")

_URL_RE = re.compile(r"https?://\S+")
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
_TOKEN_RE = re.compile(r"[a-z][a-z']{3,}")
_X_STATUS_RE = re.compile(r"(?:twitter|x|fxtwitter|vxtwitter)\.com/[^/?#]+/status(?:es)?/(\d+)", re.I)
_YT_RE = re.compile(r"(?:youtube\.com/(?:watch\?v=|shorts/)|youtu\.be/)([\w-]{6,})", re.I)

STOPWORDS = set(
    """
    that this with have from they them their there what when where which while will would
    your yours just like about been were into than then also only some more most very much
    such even over back being because could should these those does doing done dont didnt
    cant wont isnt arent wasnt here hers his him her its it's i'm you're they're we're that's
    what's there's going want know think people really thing things make made good well
    right time still always never every other after before again same need said says
    """.split()
)


def _norm_text(raw: str) -> str:
    t = _URL_RE.sub(" ", raw.lower())
    return _NON_ALNUM_RE.sub(" ", t).strip()


def norm_link(link: str | None) -> str | None:
    """Canonical key for 'the same story': X status id, YouTube id, or URL sans query."""
    if not link:
        return None
    m = _X_STATUS_RE.search(link)
    if m:
        return "x:" + m.group(1)
    m = _YT_RE.search(link)
    if m:
        return "yt:" + m.group(1)
    s = link.strip().lower()
    s = re.sub(r"^https?://", "", s)
    s = re.sub(r"^(www\.|m\.|mobile\.|amp\.)", "", s)
    if s.startswith(("media.scored.co", "media.patriots.win", "patriots.win", "scored.co")):
        return None  # unique uploads, never shared across posters
    s = s.split("#")[0].split("?")[0].rstrip("/")
    if "/" not in s or len(s) < 12:
        return None  # bare domain links are not "the same story"
    return s


def _pct(a: float, b: float, nd: int = 1) -> float:
    return round(100.0 * a / b, nd) if b else 0.0


def _q(vals: list[float], q: float) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    i = min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))
    return s[i]


def _med(vals: list[float]) -> float | None:
    return float(statistics.median(vals)) if vals else None


class InsightBuilder:
    def __init__(self, conn, analyzer, cdata: dict[str, Any]):
        self.conn = conn
        self.an = analyzer
        self.cdata = cdata
        self.mods = set(analyzer.api_mods)
        self.tier = analyzer.priv_map
        self.posts = analyzer.posts
        self.modpets = {a for a, t in analyzer.priv_map.items() if t == "modpet"} | {
            a for a, p in analyzer.author_profiles.items() if "modpet" in p.get("tags", [])
        }
        # Filled by scans
        self.post_sticky_age_h: dict[int, float] = {}
        self.post_pre_sticky: dict[int, int] = {}
        self.post_score_at: dict[int, dict[int, int]] = {}
        self.a_first_ms: dict[str, int] = {}
        self.a_last_ms: dict[str, int] = {}
        self.a_cmts: Counter[str] = Counter()
        self.a_rem: Counter[str] = Counter()

    # ------------------------------------------------------------------
    def _group(self, a: str) -> str:
        if a in self.mods:
            return "mod"
        if a in self.modpets:
            return "modpet"
        return "other"

    def _watch_coverage(self, big):
        """5-minute sticky watcher (pdw2 sticky_watch.py, source='watch'): when it started,
        and the 300+ labeled rate among posts created since then."""
        try:
            row = self.conn.execute("SELECT MIN(observed_ms) FROM post_snapshots WHERE source = 'watch'").fetchone()
        except Exception:
            row = None
        since = row[0] if row else None
        if not since:
            return {"watch_since": None}
        recent = [p for p in big if (p["created_ms"] or 0) >= since]
        lab = sum(1 for p in recent if p["is_stickied"])
        return {
            "watch_since": time.strftime("%Y-%m-%d", time.gmtime(since / 1000)),
            "labeled_since_watch": {"posts_300": len(recent), "labeled": lab, "pct": _pct(lab, len(recent))},
        }

    def _build_watch_stats(self) -> dict[str, Any] | None:
        """Exact sticky dwell-time, rotation hours, and quick-unpins from 5-min source='watch' snapshots."""
        try:
            rows = self.conn.execute(
                """SELECT post_id, observed_ms, score, COALESCE(is_stickied, 0)
                   FROM post_snapshots
                   WHERE source = 'watch'
                   ORDER BY post_id, observed_ms"""
            ).fetchall()
        except Exception:
            return None
        if not rows:
            return None

        # Group contiguous sticky runs per post
        dwell_mins: list[float] = []
        rot_hours = [0] * 24
        quick_unpins: list[dict[str, Any]] = []
        seen_posts: set[int] = set()
        max_watch_ms = max(r[1] for r in rows)

        cur_pid = None
        first_st = None
        last_st = None
        unpinned_after = False

        def flush_w(pid, f_ms, l_ms, unp):
            if pid is None or f_ms is None:
                return
            seen_posts.add(pid)
            rot_hours[int((f_ms // HOUR_MS) % 24)] += 1
            # Only measure completed dwell (either observed unpinned or >20m before end of watch window)
            if unp or (max_watch_ms - l_ms) > 20 * 60_000:
                dur = max(5.0, (l_ms - f_ms) / 60_000.0 + 5.0)
                dwell_mins.append(dur)
                if dur <= 35.0:
                    p = self.posts.get(pid)
                    if p:
                        row = self._post_mini(p)
                        row["dwell_min"] = round(dur, 1)
                        row["first_watch_ms"] = f_ms
                        quick_unpins.append(row)

        for pid, obs, _sc, is_st in rows:
            if pid != cur_pid:
                flush_w(cur_pid, first_st, last_st, unpinned_after)
                cur_pid = pid
                first_st = None
                last_st = None
                unpinned_after = False
            if is_st:
                if first_st is None:
                    first_st = obs
                last_st = obs
                unpinned_after = False
            elif first_st is not None:
                unpinned_after = True
        flush_w(cur_pid, first_st, last_st, unpinned_after)

        bins = [
            ("≤30m", 0, 35),
            ("30m–2h", 35, 120),
            ("2–6h", 120, 360),
            ("6–12h", 360, 720),
            ("12–24h", 720, 1440),
            ("24h+", 1440, 10**9),
        ]
        hist = [{"label": lbl, "n": sum(1 for d in dwell_mins if lo <= d < hi)} for lbl, lo, hi in bins]
        quick_unpins.sort(key=lambda r: (r["dwell_min"], -r["peak_score"]))
        return {
            "posts_watched": len(seen_posts),
            "completed_runs": len(dwell_mins),
            "median_dwell_min": round(_med(dwell_mins), 1) if dwell_mins else None,
            "p25_dwell_min": round(_q(dwell_mins, 0.25), 1) if dwell_mins else None,
            "p75_dwell_min": round(_q(dwell_mins, 0.75), 1) if dwell_mins else None,
            "dwell_hist": hist,
            "rotation_hours_utc": rot_hours,
            "quick_unpins": quick_unpins[:30],
        }

    def _post_mini(self, p: dict) -> dict:
        return {
            "id": p["id"],
            "uuid": p["uuid"],
            "month": p["month"],
            "day": p["day"],
            "title": _trunc(p["title"], 110),
            "author": p["author"],
            "tier": self.tier.get(p["author"], "regular"),
            "created_ms": p["created_ms"],
            "peak_score": p["peak_score"],
            "peak_comments": p["peak_comments"],
            "is_stickied": p["is_stickied"],
            "removed": bool(p["is_removed"] or p["is_deleted"]),
        }

    # ------------------------------------------------------------------
    # Snapshot scan: score at fixed ages + first observed sticky age
    # ------------------------------------------------------------------
    def scan_snapshots(self) -> None:
        print("  [ins 1/4] Sampling post score-by-age curves from hourly snapshots...")
        cur = None
        created = 0
        targets: dict[int, tuple[float, int]] = {}
        sticky_age = None
        last_pre = None

        def flush(pid):
            if pid is None:
                return
            if targets:
                self.post_score_at[pid] = {h: v[1] for h, v in targets.items()}
            if sticky_age is not None:
                self.post_sticky_age_h[pid] = sticky_age
                if last_pre is not None:
                    self.post_pre_sticky[pid] = last_pre

        for pid, obs, score, is_st in self.conn.execute(
            "SELECT post_id, observed_ms, score, is_stickied FROM post_snapshots ORDER BY post_id, observed_ms"
        ):
            if pid != cur:
                flush(cur)
                cur = pid
                p = self.posts.get(pid)
                created = p["created_ms"] if p else 0
                targets = {}
                sticky_age = None
                last_pre = None
            if not created:
                continue
            age = (obs - created) / HOUR_MS
            if is_st and sticky_age is None:
                sticky_age = age
            elif sticky_age is None:
                last_pre = score or 0
            # Keep the snapshot nearest each target age, within ±0.6h
            for h in CURVE_AGES:
                d = abs(age - h)
                if d <= 0.6:
                    prev = targets.get(h)
                    if prev is None or d < prev[0]:
                        targets[h] = (d, score or 0)
            if age < 1.25 and age >= 0.15 and 0 not in targets:
                targets[0] = (0.0, score or 0)  # first early observation
        flush(cur)

    # ------------------------------------------------------------------
    # Sticky economy
    # ------------------------------------------------------------------
    def build_sticky(self) -> dict[str, Any]:
        print("  [ins 2/4] Building sticky economy (value of a sticky, repost races, modpet ledger)...")
        posts = self.posts

        # 1. Value of a sticky: posts that were still small at first observation
        groups: dict[str, dict[int, list[int]]] = {"stickied": defaultdict(list), "never": defaultdict(list)}
        n_groups = Counter()
        for pid, sa in self.post_score_at.items():
            early = sa.get(0)
            if early is None or early > 15:
                continue
            st_age = self.post_sticky_age_h.get(pid)
            if st_age is not None and st_age <= 3.0:
                g = "stickied"
            elif st_age is None:
                g = "never"
            else:
                continue
            n_groups[g] += 1
            for h in CURVE_AGES:
                if h in sa:
                    groups[g][h].append(sa[h])

        def curve(g):
            out = []
            for h in CURVE_AGES:
                v = groups[g].get(h, [])
                if len(v) < 25:
                    continue
                out.append({"h": h, "n": len(v), "p25": _q(v, 0.25), "med": _med(v), "p75": _q(v, 0.75)})
            return out

        value_curves = {"stickied": curve("stickied"), "never": curve("never")}
        med12_s = next((c["med"] for c in value_curves["stickied"] if c["h"] == 12), None)
        med12_n = next((c["med"] for c in value_curves["never"] if c["h"] == 12), None)

        # Score reached by early-small posts: how many ever hit 300?
        hit300 = Counter()
        made_by: list[tuple] = []  # small at first sighting, stickied within 3h
        organic: list[tuple] = []  # small at first sighting, never stickied, still went big
        for pid in self.post_score_at:
            sa = self.post_score_at[pid]
            early = sa.get(0)
            if early is None or early > 15:
                continue
            st_age = self.post_sticky_age_h.get(pid)
            g = "stickied" if (st_age is not None and st_age <= 3.0) else ("never" if st_age is None else None)
            if g and posts[pid]["peak_score"] >= 300:
                hit300[g] += 1
            if g == "stickied":
                made_by.append((posts[pid]["peak_score"], pid, early, st_age))
            elif g == "never" and posts[pid]["peak_score"] >= 150:
                organic.append((posts[pid]["peak_score"], pid, early, None))

        def ex_rows(lst):
            out = []
            for peak, pid, early, st_age in sorted(lst, reverse=True)[:40]:
                row = self._post_mini(posts[pid])
                row["early"] = early
                row["sticky_h"] = round(st_age, 1) if st_age is not None else None
                out.append(row)
            return out

        # 2. Time from posting to first observed sticky (hourly resolution!)
        ttl_bins = [("<1h", 0, 1), ("1–2h", 1, 2), ("2–3h", 2, 3), ("3–6h", 3, 6), ("6–12h", 6, 12), ("12h+", 12, 10**6)]
        ttl_hist = Counter()
        for pid, age in self.post_sticky_age_h.items():
            for lbl, lo, hi in ttl_bins:
                if lo <= age < hi:
                    ttl_hist[lbl] += 1
                    break
        pre_scores = list(self.post_pre_sticky.values())
        first_obs_sticky = len(self.post_sticky_age_h) - len(pre_scores)

        # Label coverage: of posts reaching 300+, how many were ever observed stickied
        big = [p for p in posts.values() if p["peak_score"] >= 300]
        big_labeled = sum(1 for p in big if p["is_stickied"])

        # 3. Repost races: same story posted by 2+ different users within 72h
        by_key: dict[str, list[dict]] = defaultdict(list)
        for p in posts.values():
            k = norm_link(p["link"])
            if k:
                by_key[k].append(p)

        races_total = 0
        races_with_sticky = 0
        outcome = Counter()  # first_won | later_won | original_removed
        later_attempts = Counter()  # author -> times they reposted something someone else posted first
        later_wins = Counter()      # author -> times that repost got the sticky over a live original
        passed_over = Counter()     # author -> times they posted first but sticky went to a later repost
        first_wins = Counter()
        tier_later = Counter()
        tier_later_wins = Counter()
        race_rows: list[dict] = []

        for key, plist in by_key.items():
            if len({p["author"] for p in plist}) < 2:
                continue
            plist.sort(key=lambda x: x["created_ms"])
            first = plist[0]
            window = [p for p in plist if p["created_ms"] - first["created_ms"] <= 72 * HOUR_MS]
            if len({p["author"] for p in window}) < 2:
                continue
            races_total += 1
            seen_later = set()
            for p in window[1:]:
                if p["author"] != first["author"] and p["author"] not in seen_later:
                    seen_later.add(p["author"])
                    later_attempts[p["author"]] += 1
                    tier_later[self._group(p["author"])] += 1
            winners = [p for p in window if p["is_stickied"]]
            if not winners:
                continue
            races_with_sticky += 1
            w = winners[0]
            if w["author"] == first["author"]:
                outcome["first_won"] += 1
                first_wins[first["author"]] += 1
                continue
            if first["is_removed"] or first["is_deleted"]:
                outcome["original_removed"] += 1
                continue
            outcome["later_won"] += 1
            later_wins[w["author"]] += 1
            tier_later_wins[self._group(w["author"])] += 1
            passed_over[first["author"]] += 1
            race_rows.append(
                {
                    "key": key,
                    "link": first["link"],
                    "delay_min": int((w["created_ms"] - first["created_ms"]) / 60_000),
                    "n_posters": len({p["author"] for p in window}),
                    "first": self._post_mini(first),
                    "winner": self._post_mini(w),
                    "winner_group": self._group(w["author"]),
                }
            )
        race_rows.sort(key=lambda r: (r["winner_group"] != "modpet", -r["winner"]["created_ms"]))
        self.later_wins = later_wins
        self.later_attempts = later_attempts
        self.passed_over = passed_over

        tier_rates = {
            g: {
                "later_attempts": tier_later[g],
                "later_wins": tier_later_wins[g],
                "win_rate": _pct(tier_later_wins[g], tier_later[g], 2),
            }
            for g in ("modpet", "mod", "other")
        }

        # 4. Modpet / sticky ledger
        a_stickies = Counter()
        a_posts = Counter()
        a_ttl: dict[str, list[float]] = defaultdict(list)
        a_early: dict[str, list[int]] = defaultdict(list)
        for p in posts.values():
            a_posts[p["author"]] += 1
            if p["is_stickied"]:
                a_stickies[p["author"]] += 1
                age = self.post_sticky_age_h.get(p["id"])
                if age is not None:
                    a_ttl[p["author"]].append(age)
                e = self.post_score_at.get(p["id"], {}).get(0)
                if e is not None:
                    a_early[p["author"]].append(e)
        site_sticky_rate = _pct(sum(a_stickies.values()), len(posts), 2)
        ledger_authors = {a for a, _ in a_stickies.most_common(60)} | self.modpets | {a for a, _ in later_wins.most_common(25)}
        ledger = []
        for a in ledger_authors:
            if a == "[unknown]":
                continue
            prof = self.an.author_profiles.get(a, {})
            ledger.append(
                {
                    "author": a,
                    "tier": self.tier.get(a, "regular"),
                    "tags": prof.get("tags", []),
                    "posts": a_posts[a],
                    "stickies": a_stickies[a],
                    "sticky_pct": _pct(a_stickies[a], a_posts[a]),
                    "rate_x_site": round((a_stickies[a] / max(1, a_posts[a])) / max(1e-9, site_sticky_rate / 100), 1),
                    "med_ttl_h": round(_med(a_ttl[a]), 1) if a_ttl[a] else None,
                    "med_early": _med(a_early[a]),
                    "later_attempts": later_attempts[a],
                    "later_wins": later_wins[a],
                    "passed_over": passed_over[a],
                    "costicky_max": self.an.costicky_max.get(a, 0),
                    "end_state": prof.get("end_state", "active"),
                }
            )
        ledger.sort(key=lambda r: -r["stickies"])

        # 5. Concentration (HHI) by week, by first observed sticky time
        week_st: dict[str, Counter[str]] = defaultdict(Counter)
        for p in posts.values():
            if p["is_stickied"] and p["first_sticky_ms"]:
                week_st[_week_str(p["first_sticky_ms"])][p["author"]] += 1
        weekly_hhi = []
        for wk in sorted(week_st):
            ctr = week_st[wk]
            tot = sum(ctr.values())
            top_a, top_c = ctr.most_common(1)[0]
            mp = sum(c for a, c in ctr.items() if a in self.modpets)
            weekly_hhi.append(
                {
                    "week": wk,
                    "stickies": tot,
                    "authors": len(ctr),
                    "hhi": round(sum((c / tot) ** 2 for c in ctr.values()), 4),
                    "top_author": top_a,
                    "top_share": _pct(top_c, tot),
                    "modpet_share": _pct(mp, tot),
                }
            )
        tot_st = max(1, sum(a_stickies.values()))
        top_sorted = [c for _, c in a_stickies.most_common()]
        concentration = {
            "sticky_authors": len(a_stickies),
            "top1": _pct(sum(top_sorted[:1]), tot_st),
            "top5": _pct(sum(top_sorted[:5]), tot_st),
            "top10": _pct(sum(top_sorted[:10]), tot_st),
            "top25": _pct(sum(top_sorted[:25]), tot_st),
            "modpets": len(self.modpets),
            "modpet_share": _pct(sum(a_stickies[a] for a in self.modpets), tot_st),
            "modpet_post_share": _pct(sum(a_posts[a] for a in self.modpets), len(posts)),
        }

        return {
            "value": {
                "curves": value_curves,
                "n": dict(n_groups),
                "med12_stickied": med12_s,
                "med12_never": med12_n,
                "multiplier": round(med12_s / med12_n, 1) if med12_s and med12_n else None,
                "hit300": {g: {"n": hit300[g], "pct": _pct(hit300[g], n_groups[g])} for g in ("stickied", "never")},
                "made_by_sticky": ex_rows(made_by),
                "organic": ex_rows(organic),
            },
            "timing": {
                "ttl_hist": [{"label": lbl, "n": ttl_hist[lbl]} for lbl, _, _ in ttl_bins],
                "median_ttl_h": round(_med(list(self.post_sticky_age_h.values())), 2) if self.post_sticky_age_h else None,
                "median_score_before": _med(pre_scores),
                "pre_sticky_n": len(pre_scores),
                "pre_sticky_p75": _q(pre_scores, 0.75),
                "stickied_at_first_obs": first_obs_sticky,
                "labeled_of_300": {"posts_300": len(big), "labeled": big_labeled, "pct": _pct(big_labeled, len(big))},
                **self._watch_coverage(big),
            },
            "races": {
                "total": races_total,
                "with_sticky": races_with_sticky,
                "outcome": dict(outcome),
                "tier_rates": tier_rates,
                "rows": race_rows[:600],
            },
            "ledger": ledger,
            "site_sticky_rate": site_sticky_rate,
            "weekly_hhi": weekly_hhi,
            "concentration": concentration,
            "watch_stats": self._build_watch_stats(),
        }

    # ------------------------------------------------------------------
    # Ordered comment scan: thread dynamics, moderation, campaign pass 1
    # ------------------------------------------------------------------
    def scan_comments(self) -> None:
        print("  [ins 3/4] Scanning comment threads (dynamics, moderation, reply targets, copy-paste hashes)...")
        posts = self.posts
        # dynamics accumulators
        self.t50: dict[str, list[float]] = defaultdict(list)
        self.t90: dict[str, list[float]] = defaultdict(list)
        self.ttfc: dict[str, list[float]] = defaultdict(list)
        self.rank_scores: dict[str, list[int]] = defaultdict(list)
        self.depth_hist = Counter()
        self.toplevel_total = 0
        self.toplevel_replied = 0
        self.replies_total = 0
        # moderation accumulators
        self.week_src: dict[str, Counter[str]] = defaultdict(Counter)
        self.week_total: Counter[str] = Counter()
        self.reply_grp = Counter()
        self.reply_grp_rem = Counter()
        self.top_grp = Counter()
        self.top_grp_rem = Counter()
        self.recv_replies = Counter()
        self.recv_removed = Counter()
        self.recv_repliers: dict[str, set[str]] = defaultdict(set)
        self.nuke_events: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0, 10**15, 0])
        self.post_removed = Counter()
        # campaign hashes
        self.h_first: dict[int, str] = {}
        self.h_multi: dict[int, set[str]] = {}
        # ban-trigger accumulators (48h before confirmed banned user's last activity)
        banned_last_ms: dict[str, int] = {}
        heavy_regulars: set[str] = set()
        for a, prof in self.an.author_profiles.items():
            if prof.get("end_state") == "banned":
                lms = self.cdata.get("a_last_ms", {}).get(a, 0)
                if lms:
                    banned_last_ms[a] = lms
            if (prof.get("comments", 0) or 0) > 1500:
                heavy_regulars.add(a)
        self.ban_thread_users: dict[int, set[str]] = defaultdict(set)
        self.preban_words: Counter[str] = Counter()
        self.base_words: Counter[str] = Counter()
        self.preban_docs = 0
        self.base_docs = 0
        # thread-swarming accumulators (co-arrivals within 3 minutes across distinct threads)
        self.swarm_pair_threads: Counter[tuple[str, str]] = Counter()
        self.swarm_pair_gaps: dict[tuple[str, str], list[int]] = defaultdict(list)
        self.swarm_user_threads: Counter[str] = Counter()
        self._total_threads_scanned = 0
        row_counter = 0

        cur_pid = None
        cur_rows: list[tuple] = []

        def flush(pid, rows):
            if not rows:
                return
            p = posts.get(pid)
            if not p:
                return
            created = p["created_ms"]
            grp = "sticky" if p["is_stickied"] else classify_media_bucket(p["domain"], p["link"])
            offs = [(r[4] - created) / 60_000.0 for r in rows]
            offs = [o for o in offs if o >= 0]
            if offs:
                self.ttfc[grp].append(offs[0])
                self.ttfc["all"].append(offs[0])
            if len(offs) >= 10:
                h50 = offs[len(offs) // 2] / 60.0
                h90 = offs[int(0.9 * (len(offs) - 1))] / 60.0
                for g in (grp, "all"):
                    self.t50[g].append(h50)
                    self.t90[g].append(h90)
            author_of = {}
            depth = {}
            has_reply = set()
            rank = 0
            for cid, _, author, score, cms, parent, src, _txt in rows:
                author_of[cid] = author
                if parent and parent in author_of:
                    depth[cid] = depth.get(parent, 1) + 1
                    has_reply.add(parent)
                else:
                    depth[cid] = 1
                    if src not in REMOVED_SOURCES and src != "deleted":
                        rank += 1
                        b = "1" if rank == 1 else "2–3" if rank <= 3 else "4–10" if rank <= 10 else "11–25" if rank <= 25 else "26+"
                        self.rank_scores[b].append(score or 0)
            for cid, d in depth.items():
                self.depth_hist[min(d, 12)] += 1
            tops = [r[0] for r in rows if depth.get(r[0]) == 1]
            self.toplevel_total += len(tops)
            self.toplevel_replied += sum(1 for c in tops if c in has_reply)
            self.replies_total += len(rows) - len(tops)

            # Reply targets & removals
            for cid, _, author, score, cms, parent, src, _txt in rows:
                removed = src in REMOVED_SOURCES
                if parent and parent in author_of:
                    tgt = author_of[parent]
                    if tgt == author or tgt == "[unknown]":
                        continue
                    g = self._group(tgt)
                    self.reply_grp[g] += 1
                    self.recv_replies[tgt] += 1
                    if len(self.recv_repliers[tgt]) < 5000:
                        self.recv_repliers[tgt].add(author)
                    if removed:
                        self.reply_grp_rem[g] += 1
                        self.recv_removed[tgt] += 1
                else:
                    g = self._group(p["author"])
                    self.top_grp[g] += 1
                    if removed:
                        self.top_grp_rem[g] += 1

            # Coordinated thread swarming: pairs arriving within 3 minutes in the same thread
            # Uses each non-mod, non-heavy-regular user's earliest comment in this thread
            self._total_threads_scanned += 1
            first_seen: dict[str, int] = {}
            for _cid, _, author, _sc, cms, _par, _src, _txt in rows:
                if author == "[unknown]" or author in self.mods or author in heavy_regulars:
                    continue
                if author not in first_seen:
                    first_seen[author] = cms
            if 2 <= len(first_seen) <= 120:
                arr = sorted((t, u) for u, t in first_seen.items())
                for _t, u in arr:
                    self.swarm_user_threads[u] += 1
                n_arr = len(arr)
                for i in range(n_arr):
                    t_i, u_i = arr[i]
                    for j in range(i + 1, n_arr):
                        dt = arr[j][0] - t_i
                        if dt > 300_000:
                            break
                        u_j = arr[j][1]
                        pair = (u_i, u_j) if u_i < u_j else (u_j, u_i)
                        self.swarm_pair_threads[pair] += 1
                        gl = self.swarm_pair_gaps[pair]
                        if len(gl) < 25:
                            gl.append(dt // 1000)

        q = """SELECT id, post_id, author, score, created_ms, comment_parent_id, removal_source, raw_content
               FROM comments WHERE created_ms IS NOT NULL AND created_ms > 0
               ORDER BY post_id, created_ms"""
        for row in self.conn.execute(q):
            cid, pid, author, score, cms, parent, src, txt = row
            author = author or "[unknown]"
            if pid != cur_pid:
                flush(cur_pid, cur_rows)
                cur_pid = pid
                cur_rows = []
            cur_rows.append((cid, pid, author, score, cms, parent, src, None))

            # per-author ms bounds
            if author not in self.a_first_ms or cms < self.a_first_ms[author]:
                self.a_first_ms[author] = cms
            if author not in self.a_last_ms or cms > self.a_last_ms[author]:
                self.a_last_ms[author] = cms
            self.a_cmts[author] += 1

            wk = _week_str(cms)
            self.week_total[wk] += 1
            if src:
                sg = SOURCE_GROUP.get(src)
                if sg:
                    self.week_src[wk][sg] += 1
            if src in REMOVED_SOURCES:
                self.a_rem[author] += 1
                self.post_removed[pid] += 1
            if src in ("nuke", "nukePending"):
                ev = self.nuke_events[(author, _day_str(cms))]
                ev[0] += 1
                ev[2] = min(ev[2], cms)
                ev[3] = max(ev[3], cms)

            # campaign pass 1: who posts identical text
            if txt and author not in self.mods and author != "[unknown]":
                n = _norm_text(txt)
                if len(n) >= 40:
                    h = hash(n)
                    fa = self.h_first.get(h)
                    if fa is None:
                        self.h_first[h] = author
                    elif fa != author:
                        s = self.h_multi.get(h)
                        if s is None:
                            self.h_multi[h] = {fa, author}
                        else:
                            s.add(author)

            # Ban-trigger threads & pre-ban 48h surviving vocabulary vs 1-in-20 site baseline
            row_counter += 1
            blms = banned_last_ms.get(author)
            if blms and (blms - 48 * HOUR_MS) <= cms <= blms:
                self.ban_thread_users[pid].add(author)
                if txt and src not in REMOVED_SOURCES:
                    self.preban_docs += 1
                    for w in set(_TOKEN_RE.findall(_URL_RE.sub(" ", txt.lower()))):
                        if w not in STOPWORDS:
                            self.preban_words[w] += 1
            elif txt and src not in REMOVED_SOURCES and (row_counter % 20 == 0):
                self.base_docs += 1
                for w in set(_TOKEN_RE.findall(_URL_RE.sub(" ", txt.lower()))):
                    if w not in STOPWORDS:
                        self.base_words[w] += 1
        flush(cur_pid, cur_rows)
        self.h_first.clear()

    # ------------------------------------------------------------------
    def build_dynamics(self) -> dict[str, Any]:
        groups = ["X (Twitter)", "Image / Meme Host", "News & Blogs", "Video Platforms", "Self / Text", "sticky"]
        # Score-by-age curves by content type (non-stickied unless group == sticky)
        g_scores: dict[str, dict[int, list[int]]] = {g: defaultdict(list) for g in groups}
        for pid, sa in self.post_score_at.items():
            p = self.posts.get(pid)
            if not p:
                continue
            g = "sticky" if p["is_stickied"] else classify_media_bucket(p["domain"], p["link"])
            if g not in g_scores:
                continue
            for h in CURVE_AGES:
                if h in sa:
                    g_scores[g][h].append(sa[h])
        score_curves = {
            g: [{"h": h, "n": len(v), "med": _med(v), "p90": _q(v, 0.9)} for h in CURVE_AGES if len(v := g_scores[g].get(h, [])) >= 25]
            for g in groups
        }
        # Share of final score reached by age h (non-sticky, final >= 50)
        frac: dict[int, list[float]] = defaultdict(list)
        for pid, sa in self.post_score_at.items():
            p = self.posts.get(pid)
            if not p or p["is_stickied"] or p["peak_score"] < 50:
                continue
            for h in CURVE_AGES:
                if h in sa:
                    frac[h].append(min(1.0, sa[h] / p["peak_score"]))
        score_frac = [{"h": h, "med_pct": round(100 * _med(frac[h]), 1)} for h in CURVE_AGES if len(frac[h]) >= 25]

        def summ(d):
            return {g: {"n": len(v), "med": round(_med(v), 2), "p75": round(_q(v, 0.75), 2)} for g, v in d.items() if len(v) >= 25}

        rank_order = ["1", "2–3", "4–10", "11–25", "26+"]
        early_adv = [
            {"rank": b, "n": len(self.rank_scores[b]), "mean": round(sum(self.rank_scores[b]) / max(1, len(self.rank_scores[b])), 2), "med": _med(self.rank_scores[b])}
            for b in rank_order
            if self.rank_scores[b]
        ]
        total_c = sum(self.depth_hist.values())

        # Ratioed / flame-war posts (high comments-to-score ratio) + Flair breakdown (zero extra DB scan)
        controv_posts: list[dict[str, Any]] = []
        by_type_ratio: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0])  # [cmts, score, posts]
        flair_agg: dict[str, list] = defaultdict(lambda: [0, 0, 0, [], 0, 0])  # [n, st, rem, scores, cmts, score_sum]
        for p in self.posts.values():
            psc = max(1, p.get("peak_score") or 0)
            pcm = max(0, p.get("peak_comments") or 0)
            grp = "sticky" if p["is_stickied"] else classify_media_bucket(p["domain"], p["link"])
            bt = by_type_ratio[grp]
            bt[0] += pcm
            bt[1] += psc
            bt[2] += 1
            if pcm >= 25:
                ratio = round(pcm / psc, 2)
                if ratio >= 0.8:
                    row = self._post_mini(p)
                    row["ratio"] = ratio
                    controv_posts.append(row)
            fl = (p.get("flair") or "").strip()
            if fl:
                fa = flair_agg[fl]
                fa[0] += 1
                if p["is_stickied"]:
                    fa[1] += 1
                if p["is_removed"]:
                    fa[2] += 1
                fa[3].append(p["peak_score"] or 0)
                fa[4] += pcm
                fa[5] += psc
        controv_posts.sort(key=lambda r: (r["ratio"], r["peak_comments"]), reverse=True)
        by_type_out = [
            {
                "group": g,
                "posts": v[2],
                "comments": v[0],
                "score": v[1],
                "cmts_per_100pts": round(100.0 * v[0] / max(1, v[1]), 1),
            }
            for g, v in sorted(by_type_ratio.items(), key=lambda kv: -kv[1][0] / max(1, kv[1][1]))
            if v[2] >= 25
        ]
        flairs = [
            {
                "flair": fl,
                "posts": v[0],
                "stickies": v[1],
                "sticky_pct": _pct(v[1], v[0]),
                "removed_pct": _pct(v[2], v[0]),
                "med_score": _med(v[3]),
                "cmts_per_100pts": round(100.0 * v[4] / max(1, v[5]), 1),
            }
            for fl, v in flair_agg.items()
            if v[0] >= 25
        ]
        flairs.sort(key=lambda r: -r["posts"])

        return {
            "ages": CURVE_AGES,
            "score_curves": score_curves,
            "score_frac": score_frac,
            "ttfc_min": summ(self.ttfc),
            "t50_h": summ(self.t50),
            "t90_h": summ(self.t90),
            "early_advantage": early_adv,
            "depth": [{"d": d, "n": self.depth_hist[d], "pct": _pct(self.depth_hist[d], total_c)} for d in sorted(self.depth_hist)],
            "toplevel_reply_rate": _pct(self.toplevel_replied, self.toplevel_total),
            "reply_share": _pct(self.replies_total, self.replies_total + self.toplevel_total),
            "controversy": {
                "posts": controv_posts[:120],
                "by_type": by_type_out,
            },
            "flairs": flairs[:60],
        }

    # ------------------------------------------------------------------
    def build_moderation(self) -> dict[str, Any]:
        weeks = sorted(self.week_total)
        weekly = [
            {
                "week": wk,
                "comments": self.week_total[wk],
                "filter": self.week_src[wk]["filter"],
                "mod": self.week_src[wk]["mod"],
                "nuke": self.week_src[wk]["nuke"],
                "deleted": self.week_src[wk]["deleted"],
            }
            for wk in weeks
        ]
        reply_targets = [
            {
                "group": g,
                "replies": self.reply_grp[g],
                "removed": self.reply_grp_rem[g],
                "rate": _pct(self.reply_grp_rem[g], self.reply_grp[g], 2),
                "top_level": self.top_grp[g],
                "top_removed": self.top_grp_rem[g],
                "top_rate": _pct(self.top_grp_rem[g], self.top_grp[g], 2),
            }
            for g in ("mod", "modpet", "other")
        ]
        base_rate = reply_targets[2]["rate"]
        per_target = []
        for a, n in self.recv_replies.items():
            if n < 150:
                continue
            per_target.append(
                {
                    "author": a,
                    "tier": self.tier.get(a, "regular"),
                    "group": self._group(a),
                    "replies": n,
                    "repliers": len(self.recv_repliers[a]),
                    "removed": self.recv_removed[a],
                    "rate": _pct(self.recv_removed[a], n, 2),
                    "x_base": round(_pct(self.recv_removed[a], n, 3) / max(0.01, base_rate), 2),
                }
            )
        per_target.sort(key=lambda r: -r["replies"])

        nukes = []
        for (a, day), (n, _, t0, t1) in self.nuke_events.items():
            if n < 5:
                continue
            prof = self.an.author_profiles.get(a, {})
            nukes.append(
                {
                    "author": a,
                    "tier": self.tier.get(a, "regular"),
                    "day": day,
                    "nuked": n,
                    "span_min": int((t1 - t0) / 60_000),
                    "total_cmts": self.a_cmts[a],
                    "end_state": prof.get("end_state", "active"),
                    "gone_days": prof.get("gone_days", 0),
                    "gone_hours": prof.get("gone_hours", prof.get("gone_days", 0) * 24),
                    "lifespan_d": round((self.a_last_ms.get(a, 0) - self.a_first_ms.get(a, 0)) / DAY_MS, 1),
                }
            )
        nukes.sort(key=lambda r: (r["day"], r["nuked"]), reverse=True)

        threads = []
        for pid, n in self.post_removed.most_common(80):
            p = self.posts.get(pid)
            if not p:
                continue
            row = self._post_mini(p)
            row["removed_cmts"] = n
            row["removed_pct"] = _pct(n, max(1, p["peak_comments"]))
            threads.append(row)

        # Ban-trigger threads & pre-ban 48h keyword lift
        ban_threads = []
        for pid, uset in sorted(self.ban_thread_users.items(), key=lambda kv: -len(kv[1])):
            if len(uset) < 3:
                break
            p = self.posts.get(pid)
            if not p:
                continue
            row = self._post_mini(p)
            row["banned_users"] = len(uset)
            row["sample_users"] = sorted(uset)[:6]
            ban_threads.append(row)
            if len(ban_threads) >= 50:
                break

        ban_keywords = []
        if self.preban_docs >= 50 and self.base_docs >= 500:
            for w, cnt in self.preban_words.items():
                if cnt < 18:
                    continue
                p_rate = cnt / self.preban_docs
                b_cnt = self.base_words.get(w, 0)
                b_rate = (b_cnt + 1) / self.base_docs
                lift = p_rate / b_rate
                if lift >= 1.8:
                    ban_keywords.append({
                        "word": w,
                        "preban_hits": cnt,
                        "lift": round(lift, 2),
                        "preban_pct": round(100 * p_rate, 2),
                    })
            ban_keywords.sort(key=lambda r: (-r["lift"], -r["preban_hits"]))

        tot = {k: sum(w[k] for w in weekly) for k in ("comments", "filter", "mod", "nuke", "deleted")}
        return {
            "totals": tot,
            "weekly": weekly,
            "reply_targets": reply_targets,
            "per_target": per_target[:250],
            "nuke_events": nukes[:400],
            "removed_threads": threads,
            "ban_triggers": {
                "threads": ban_threads,
                "keywords": ban_keywords[:35],
                "preban_docs": self.preban_docs,
            },
            "removal_by_age": None,  # filled from ops in build.py
        }

    # ------------------------------------------------------------------
    # Campaigns & evasion chains (second comment pass)
    # ------------------------------------------------------------------
    def build_campaigns(self) -> dict[str, Any]:
        print("  [ins 4/4] Clustering copy-paste campaigns & ban-evasion chains...")
        qualifying = {h for h, s in self.h_multi.items() if len(s) >= 3}
        self.h_multi.clear()

        profiles = self.an.author_profiles
        end_cut = max(self.a_last_ms.values()) if self.a_last_ms else 0

        def lifespan_d(a):
            return (self.a_last_ms.get(a, 0) - self.a_first_ms.get(a, 0)) / DAY_MS

        # Evasion candidates: short-lived accounts that ended badly or carry a generated name
        cands = set()
        for a, n in self.a_cmts.items():
            if a == "[unknown]" or a in self.mods:
                continue
            gen = bool(GENERATED_NAME_RE.match(a))
            if n < (3 if gen else 5):
                continue
            if lifespan_d(a) > 30:
                continue
            if end_cut - self.a_last_ms.get(a, end_cut) < 2 * DAY_MS:
                continue  # still active; cannot be a predecessor-of-record yet (may still be successor)
            es = profiles.get(a, {}).get("end_state")
            if gen or es in ("banned", "muzzled") or self.a_rem[a] >= max(3, 0.3 * n):
                cands.add(a)
        # Successors may be still active: any short-lived/new account first seen in window
        succ_pool = {
            a
            for a, n in self.a_cmts.items()
            if a not in self.mods and a != "[unknown]" and n >= 3 and lifespan_d(a) <= 30
        }
        track = cands | succ_pool

        occ: dict[int, list[tuple]] = defaultdict(list)
        sample: dict[int, str] = {}
        tok: dict[str, Counter[str]] = defaultdict(Counter)
        a_hashes: dict[str, set[int]] = defaultdict(set)
        for cid, pid, author, cms, src, txt in self.conn.execute(
            "SELECT id, post_id, author, created_ms, removal_source, raw_content FROM comments WHERE raw_content IS NOT NULL AND created_ms > 0"
        ):
            if not author or author in self.mods:
                continue
            n = _norm_text(txt)
            if len(n) >= 40:
                h = hash(n)
                if h in qualifying:
                    occ[h].append((author, cms, src in REMOVED_SOURCES, pid, cid))
                    if h not in sample:
                        sample[h] = _trunc(txt, 300)
                    a_hashes[author].add(h)
            if author in track:
                for t in _TOKEN_RE.findall(n.replace(" ", "  ") if False else txt.lower()):
                    if t not in STOPWORDS and len(t) <= 24:
                        tok[author][t] += 1

        # ---- Scripts (exact texts by >=3 accounts) ----
        heavy = {a for a, n in self.a_cmts.items() if n >= 300}
        scripts = []
        for h, lst in occ.items():
            authors = Counter(o[0] for o in lst)
            if len(authors) < 3:
                continue
            removed = sum(1 for o in lst if o[2])
            light_auth = [a for a in authors if a not in heavy]
            first = min(o[1] for o in lst)
            last = max(o[1] for o in lst)
            scripts.append(
                {
                    "h": h,
                    "text": sample.get(h, ""),
                    "accounts": len(authors),
                    "uses": len(lst),
                    "removed": removed,
                    "removed_pct": _pct(removed, len(lst)),
                    "threads": len({o[3] for o in lst}),
                    "first_ms": first,
                    "last_ms": last,
                    "light_accounts": len(light_auth),
                    "authors": dict(authors),
                }
            )

        # ---- Campaigns: scripts linked by shared (non-heavy) accounts ----
        parent: dict[int, int] = {}

        def find(x):
            while parent.get(x, x) != x:
                parent[x] = parent.get(parent[x], parent[x])
                x = parent[x]
            return x

        by_author_scripts: dict[str, list[int]] = defaultdict(list)
        for i, s in enumerate(scripts):
            parent[i] = i
            for a in s["authors"]:
                if a not in heavy:
                    by_author_scripts[a].append(i)
        for a, idxs in by_author_scripts.items():
            for j in idxs[1:]:
                ri, rj = find(idxs[0]), find(j)
                if ri != rj:
                    parent[rj] = ri
        comp: dict[int, list[int]] = defaultdict(list)
        for i in range(len(scripts)):
            comp[find(i)].append(i)

        campaigns = []
        script_campaign: dict[int, int] = {}
        for root, idxs in comp.items():
            sc = [scripts[i] for i in idxs]
            authors = Counter()
            for s in sc:
                authors.update(s["authors"])
            uses = sum(s["uses"] for s in sc)
            removed = sum(s["removed"] for s in sc)
            first = min(s["first_ms"] for s in sc)
            last = max(s["last_ms"] for s in sc)
            acct_rows = []
            for a, n in authors.most_common():
                prof = profiles.get(a, {})
                acct_rows.append(
                    {
                        "author": a,
                        "tier": self.tier.get(a, "regular"),
                        "uses": n,
                        "total_cmts": self.a_cmts[a],
                        "removed_pct": _pct(self.a_rem[a], self.a_cmts[a]),
                        "first_ms": self.a_first_ms.get(a),
                        "last_ms": self.a_last_ms.get(a),
                        "lifespan_h": round((self.a_last_ms.get(a, 0) - self.a_first_ms.get(a, 0)) / HOUR_MS, 1),
                        "generated": bool(GENERATED_NAME_RE.match(a)),
                        "end_state": prof.get("end_state", "active" if a in profiles else "unprofiled"),
                        "heavy": a in heavy,
                    }
                )
            light = [r for r in acct_rows if not r["heavy"]]
            short = sum(1 for r in light if r["lifespan_h"] <= 72)
            light_names = [r["author"] for r in light]
            # Removed comments are stored with empty text, so scripts only match surviving copies;
            # measure moderation response from the participating accounts' overall removal rate.
            acct_rem = _pct(sum(self.a_rem[a] for a in light_names), sum(self.a_cmts[a] for a in light_names))
            n_gen = sum(1 for r in light if r["generated"])
            kind = (
                "raid"
                if len(light) >= 3 and (short / len(light) >= 0.5 or acct_rem >= 30 or n_gen >= 2)
                else "copypasta"
            )
            cid_ = len(campaigns)
            for i in idxs:
                script_campaign[i] = cid_
            campaigns.append(
                {
                    "id": cid_,
                    "kind": kind,
                    "scripts": len(sc),
                    "accounts": len(authors),
                    "light_accounts": len(light),
                    "short_lived": short,
                    "generated": n_gen,
                    "uses": uses,
                    "acct_removed_pct": acct_rem,
                    "first_ms": first,
                    "last_ms": last,
                    "span_h": round((last - first) / HOUR_MS, 1),
                    "texts": [s["text"] for s in sorted(sc, key=lambda s: -s["uses"])[:6]],
                    "account_rows": acct_rows[:60],
                }
            )
        campaigns.sort(key=lambda c: (c["kind"] != "raid", -c["light_accounts"], -c["uses"]))
        campaigns_rank = {}
        for i, c in enumerate(campaigns):
            campaigns_rank[c["id"]] = i
            c["rank"] = i

        # ---- Evasion chains ----
        # TF-IDF over tracked accounts
        df = Counter()
        for a, c in tok.items():
            df.update(c.keys())
        N = max(1, len(tok))
        vecs: dict[str, dict[str, float]] = {}
        for a, c in tok.items():
            v = {}
            for t, f in c.items():
                d = df[t]
                if d < 2 or d > 0.25 * N:
                    continue
                v[t] = (1 + math.log(f)) * math.log(N / d)
            top = dict(sorted(v.items(), key=lambda x: -x[1])[:250])
            norm = math.sqrt(sum(x * x for x in top.values())) or 1.0
            vecs[a] = {t: x / norm for t, x in top.items()}

        def cos(a, b):
            va, vb = vecs.get(a), vecs.get(b)
            if not va or not vb:
                return 0.0
            if len(va) > len(vb):
                va, vb = vb, va
            return sum(x * vb.get(t, 0.0) for t, x in va.items())

        author_campaign: dict[str, set[int]] = defaultdict(set)
        for i, s in enumerate(scripts):
            for a in s["authors"]:
                if a not in heavy:
                    author_campaign[a].add(script_campaign[i])

        succ_sorted = sorted(succ_pool, key=lambda a: self.a_first_ms.get(a, 0))
        firsts = [self.a_first_ms.get(a, 0) for a in succ_sorted]
        import bisect

        edges: list[tuple[float, str, str, str]] = []
        weak: list[tuple[float, str, str]] = []
        for a in cands:
            la = self.a_last_ms.get(a, 0)
            lo = bisect.bisect_left(firsts, la - 2 * HOUR_MS)
            hi = bisect.bisect_right(firsts, la + 7 * DAY_MS)
            best = None
            for b in succ_sorted[lo:hi]:
                if b == a or self.a_first_ms.get(b, 0) <= self.a_first_ms.get(a, 0):
                    continue
                shared_camp = author_campaign.get(a, set()) & author_campaign.get(b, set())
                shared_script = bool(a_hashes.get(a, set()) & a_hashes.get(b, set()))
                c = cos(a, b)
                score = c
                why = []
                if shared_script:
                    score += 0.6
                    why.append("same script")
                elif shared_camp:
                    score += 0.45
                    why.append("same campaign")
                if c >= 0.2:
                    why.append(f"vocab {c:.2f}")
                gen_a, gen_b = bool(GENERATED_NAME_RE.match(a)), bool(GENERATED_NAME_RE.match(b))
                if gen_a and gen_b:
                    score += 0.08
                    why.append("both generated names")
                if score >= 0.5 and (best is None or score > best[0]):
                    best = (round(score, 2), a, b, " · ".join(why))
                elif 0.3 <= score < 0.5:
                    weak.append((round(score, 2), a, b))
            if best:
                edges.append(best)

        # Keep each successor's strongest predecessor, then walk chains
        best_pred: dict[str, tuple] = {}
        for e in edges:
            b = e[2]
            if b not in best_pred or e[0] > best_pred[b][0]:
                best_pred[b] = e
        nxt: dict[str, tuple] = {e[1]: e for e in best_pred.values()}
        has_pred = set(best_pred)
        chains = []
        for start in nxt:
            if start in has_pred:
                continue
            path = [start]
            links = []
            seen = {start}
            while path[-1] in nxt:
                e = nxt[path[-1]]
                if e[2] in seen:
                    break
                links.append({"score": e[0], "why": e[3]})
                path.append(e[2])
                seen.add(e[2])
            if len(path) < 2:
                continue
            accts = []
            for a in path:
                prof = profiles.get(a, {})
                accts.append(
                    {
                        "author": a,
                        "tier": self.tier.get(a, "regular"),
                        "first_ms": self.a_first_ms.get(a),
                        "last_ms": self.a_last_ms.get(a),
                        "cmts": self.a_cmts[a],
                        "removed_pct": _pct(self.a_rem[a], self.a_cmts[a]),
                        "generated": bool(GENERATED_NAME_RE.match(a)),
                        "end_state": prof.get("end_state", "unprofiled"),
                    }
                )
            chains.append(
                {
                    "length": len(path),
                    "accounts": accts,
                    "links": links,
                    "min_score": min(l["score"] for l in links),
                    "first_ms": accts[0]["first_ms"],
                    "last_ms": accts[-1]["last_ms"],
                    "total_cmts": sum(x["cmts"] for x in accts),
                    "removed_pct": _pct(sum(self.a_rem[a] for a in path), sum(self.a_cmts[a] for a in path)),
                }
            )
        chains.sort(key=lambda c: (-c["length"], -c["min_score"]))

        # ---- Generated-name accounts vs chosen names ----
        gen_rows = []
        stats = {"generated": [0, 0, 0, []], "chosen": [0, 0, 0, []]}
        for a, n in self.a_cmts.items():
            if a == "[unknown]":
                continue
            k = "generated" if GENERATED_NAME_RE.match(a) else "chosen"
            st = stats[k]
            st[0] += 1
            st[1] += n
            st[2] += self.a_rem[a]
            st[3].append(lifespan_d(a))
            if k == "generated":
                prof = profiles.get(a, {})
                gen_rows.append(
                    {
                        "author": a,
                        "tier": self.tier.get(a, "regular"),
                        "cmts": n,
                        "removed_pct": _pct(self.a_rem[a], n),
                        "first_ms": self.a_first_ms.get(a),
                        "last_ms": self.a_last_ms.get(a),
                        "lifespan_h": round(lifespan_d(a) * 24, 1),
                        "end_state": prof.get("end_state", "unprofiled"),
                        "in_campaign": bool(author_campaign.get(a)),
                    }
                )
        gen_rows.sort(key=lambda r: -(r["last_ms"] or 0))
        name_stats = {
            k: {
                "accounts": v[0],
                "cmts": v[1],
                "removed_pct": _pct(v[2], v[1]),
                "median_lifespan_h": round(24 * _med(v[3]), 1) if v[3] else None,
            }
            for k, v in stats.items()
        }

        for s in scripts:
            s.pop("authors", None)
            s.pop("h", None)

        raid_ids = {c["id"] for c in campaigns if c["kind"] == "raid"}
        self.campaign_of = {
            a: {campaigns_rank[c] for c in cs if c in raid_ids}
            for a, cs in author_campaign.items()
            if cs & raid_ids
        }
        self.chain_of = {}
        for i, ch in enumerate(chains):
            for x in ch["accounts"]:
                self.chain_of.setdefault(x["author"], i)
        # Coordinated thread swarms (pairs arriving within 5 min across >= 5 threads with strong lift)
        n_thr = max(1, self._total_threads_scanned)
        swarms = []
        for (u1, u2), co in self.swarm_pair_threads.items():
            if co < 5:
                continue
            t1 = self.swarm_user_threads.get(u1, 1)
            t2 = self.swarm_user_threads.get(u2, 1)
            exp = (t1 * t2) / n_thr
            lift = co / max(0.05, exp)
            if lift < 4.0:
                continue
            gaps = self.swarm_pair_gaps.get((u1, u2), [])
            swarms.append({
                "u1": u1,
                "tier1": self.tier.get(u1, "regular"),
                "u2": u2,
                "tier2": self.tier.get(u2, "regular"),
                "co_threads": co,
                "u1_threads": t1,
                "u2_threads": t2,
                "med_gap_s": int(_med(gaps)) if gaps else 0,
                "lift": round(lift, 1),
            })
        swarms.sort(key=lambda r: (-r["co_threads"], -r["lift"]))

        # Rapid multi-account link cascades (same exact URL / X status pushed by >= 3 accounts within 20 min)
        by_story: dict[str, list[dict]] = defaultdict(list)
        for p in self.posts.values():
            if p["author"] in self.mods or p["author"] == "[unknown]":
                continue
            sk = norm_link(p.get("link"))
            if sk:
                by_story[sk].append(p)
        cascades = []
        for sk, plist in by_story.items():
            if len(plist) < 3:
                continue
            plist.sort(key=lambda p: p["created_ms"])
            # Sliding 20-min window for max distinct authors
            best_win: list[dict] = []
            for i in range(len(plist)):
                seen_a = {plist[i]["author"]}
                win = [plist[i]]
                t0 = plist[i]["created_ms"]
                for j in range(i + 1, len(plist)):
                    if plist[j]["created_ms"] - t0 > 20 * 60_000:
                        break
                    if plist[j]["author"] not in seen_a:
                        seen_a.add(plist[j]["author"])
                        win.append(plist[j])
                if len(win) > len(best_win):
                    best_win = win
            if len(best_win) >= 3:
                span_s = max(1, int((best_win[-1]["created_ms"] - best_win[0]["created_ms"]) / 1000))
                p0 = best_win[0]
                cascades.append({
                    "story_key": sk,
                    "day": p0["day"],
                    "month": p0["month"],
                    "title": _trunc(p0["title"], 120),
                    "x_handle": p0.get("x_handle") or "",
                    "domain": p0.get("domain") or "",
                    "accounts": len(best_win),
                    "span_s": span_s,
                    "stickied": any(p["is_stickied"] for p in best_win),
                    "posts": [
                        {
                            "id": p["id"], "uuid": p["uuid"], "month": p["month"],
                            "author": p["author"], "tier": self.tier.get(p["author"], "regular"),
                            "dt_s": int((p["created_ms"] - p0["created_ms"]) / 1000),
                            "score": p["peak_score"], "sticky": bool(p["is_stickied"]),
                        }
                        for p in best_win[:8]
                    ],
                })
        cascades.sort(key=lambda r: (-r["accounts"], r["span_s"]))

        return {
            "campaigns": campaigns[:150],
            "summary": {
                "scripts": len(scripts),
                "campaigns": len(campaigns),
                "raids": sum(1 for c in campaigns if c["kind"] == "raid"),
                "raid_accounts": sum(c["light_accounts"] for c in campaigns if c["kind"] == "raid"),
                "chains": len(chains),
                "chain_accounts": sum(c["length"] for c in chains),
                "candidates": len(cands),
                "swarms": len(swarms),
                "cascades": len(cascades),
            },
            "chains": chains[:200],
            "name_stats": name_stats,
            "generated_accounts": gen_rows,
            "swarms": swarms[:80],
            "cascades": cascades[:80],
        }

    # ------------------------------------------------------------------
    def build_community(self) -> dict[str, Any]:
        weeks = self.an.all_weeks
        widx = {w: i for i, w in enumerate(weeks)}
        a_weeks = self.cdata["a_weeks"]
        # Cohort retention (cohort week 0 skipped: it mixes in all pre-existing users)
        cohort_members: dict[int, list[set[int]]] = defaultdict(list)
        for a, ctr in a_weeks.items():
            if a == "[unknown]":
                continue
            idxs = {widx[w] for w in ctr if w in widx}
            if not idxs:
                continue
            f = min(idxs)
            if f < 3:  # first weeks of the scrape mostly "discover" pre-existing users
                continue
            cohort_members[f].append(idxs)
        max_k = 12
        retention = []
        for f in sorted(cohort_members):
            members = cohort_members[f]
            row = {"week": weeks[f], "size": len(members), "ret": []}
            for k in range(1, max_k + 1):
                if f + k >= len(weeks) - 1:  # skip incomplete final week
                    break
                row["ret"].append(_pct(sum(1 for s in members if (f + k) in s), len(members)))
            # "still around": active in any of the last 3 complete weeks
            tail = set(range(max(f + 1, len(weeks) - 4), len(weeks) - 1))
            row["still_active"] = _pct(sum(1 for s in members if s & tail), len(members))
            retention.append(row)

        # Voice concentration per week
        wk_counts: dict[str, list[int]] = defaultdict(list)
        for a, ctr in a_weeks.items():
            if a == "[unknown]":
                continue
            for w, n in ctr.items():
                wk_counts[w].append(n)
        concentration = []
        for w in weeks:
            c = sorted(wk_counts.get(w, []), reverse=True)
            tot = sum(c) or 1
            k1 = max(1, len(c) // 100)
            k10 = max(1, len(c) // 10)
            concentration.append(
                {
                    "week": w,
                    "authors": len(c),
                    "top1_pct": _pct(sum(c[:k1]), tot),
                    "top10_pct": _pct(sum(c[:k10]), tot),
                    "top50_share_users": next((i + 1 for i, s in enumerate(_cumsum(c)) if s >= tot / 2), len(c)),
                }
            )

        # Reply network: most replied-to + strongest mutual pairs (SQL join on parent id)
        most_replied = [
            {
                "author": a,
                "tier": self.tier.get(a, "regular"),
                "replies": n,
                "repliers": len(self.recv_repliers[a]),
                "removed_pct": _pct(self.recv_removed[a], n),
                "per_cmt": round(n / max(1, self.a_cmts[a]), 2),
                "cmts": self.a_cmts[a],
            }
            for a, n in self.recv_replies.most_common(200)
        ]
        pair_ct: dict[tuple[str, str], int] = {}
        for a, b, n in self.conn.execute(
            """SELECT c.author, pc.author, COUNT(*) FROM comments c
               JOIN comments pc ON pc.id = c.comment_parent_id
               WHERE c.author IS NOT NULL AND pc.author IS NOT NULL AND c.author <> pc.author
               GROUP BY c.author, pc.author HAVING COUNT(*) >= 12"""
        ):
            pair_ct[(a, b)] = n
        pairs = []
        seen = set()
        for (a, b), n in pair_ct.items():
            key = (a, b) if a < b else (b, a)
            if key in seen:
                continue
            back = pair_ct.get((b, a), 0)
            if back < 12:
                continue
            seen.add(key)
            pairs.append(
                {
                    "a": key[0],
                    "a_tier": self.tier.get(key[0], "regular"),
                    "b": key[1],
                    "b_tier": self.tier.get(key[1], "regular"),
                    "a_to_b": pair_ct.get(key, 0),
                    "b_to_a": pair_ct.get((key[1], key[0]), 0),
                    "total": n + back,
                    "balance": round(min(n, back) / max(n, back), 2),
                }
            )
        pairs.sort(key=lambda r: -r["total"])
        return {
            "retention": retention,
            "concentration": concentration,
            "most_replied": most_replied,
            "pairs": pairs[:300],
        }

    # ------------------------------------------------------------------
    def build_source_trends(self) -> dict[str, Any]:
        months = sorted({p["month"] for p in self.posts.values()})
        xm: dict[str, Counter[str]] = defaultdict(Counter)
        dm: dict[str, Counter[str]] = defaultdict(Counter)
        for p in self.posts.values():
            if p["x_handle"]:
                xm[p["x_handle"]][p["month"]] += 1
            d = (p["domain"] or "").lower()
            if d and d not in GENERIC_HOST_DOMAINS:
                dm[d][p["month"]] += 1
        # Use complete months only for the trend comparison
        full = months[:-1] if len(months) > 2 else months
        recent, prior = full[-1:], full[-3:-1]

        def rows(src: dict[str, Counter[str]], min_total: int):
            out = []
            for k, ctr in src.items():
                tot = sum(ctr.values())
                if tot < min_total:
                    continue
                r = sum(ctr[m] for m in recent) / max(1, len(recent))
                pr = sum(ctr[m] for m in prior) / max(1, len(prior))
                out.append(
                    {
                        "key": k,
                        "total": tot,
                        "series": [ctr.get(m, 0) for m in months],
                        "recent": round(r, 1),
                        "prior": round(pr, 1),
                        "delta": round(r - pr, 1),
                        "ratio": round((r + 1) / (pr + 1), 2),
                    }
                )
            return out

        xr = rows(xm, 40)
        dr = rows(dm, 40)
        return {
            "months": months,
            "recent_months": recent,
            "prior_months": prior,
            "x_rising": sorted(xr, key=lambda r: (-r["ratio"], -r["recent"]))[:40],
            "x_falling": sorted([r for r in xr if r["prior"] >= 8], key=lambda r: (r["ratio"], -r["prior"]))[:40],
            "d_rising": sorted(dr, key=lambda r: (-r["ratio"], -r["recent"]))[:40],
            "d_falling": sorted([r for r in dr if r["prior"] >= 8], key=lambda r: (r["ratio"], -r["prior"]))[:40],
        }

    # ------------------------------------------------------------------
    def run(self) -> dict[str, Any]:
        self.scan_snapshots()
        sticky = self.build_sticky()
        self.scan_comments()
        dynamics = self.build_dynamics()
        moderation = self.build_moderation()
        community = self.build_community()
        campaigns = self.build_campaigns()
        return {
            "sticky": sticky,
            "dynamics": dynamics,
            "moderation": moderation,
            "community": community,
            "campaigns": campaigns,
            "source_trends": self.build_source_trends(),
            "_author_counts": {
                "later_wins": self.later_wins,
                "later_attempts": self.later_attempts,
                "passed_over": self.passed_over,
                "campaign_of": self.campaign_of,
                "chain_of": self.chain_of,
            },
        }


def _cumsum(vals):
    s = 0
    for v in vals:
        s += v
        yield s
