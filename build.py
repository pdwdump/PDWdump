#!/usr/bin/env python3
"""Build trimmed SQLite shards + precomputed JSON shards for pdw3 GitHub Pages.

Usage:
    python3 build.py
    python3 build.py --db /home/kai/Code/pdw2/patriots.db --out docs/data
    python3 build.py --skip-shards   # fast JSON-only rebuild
    python3 build.py --shards latest # JSON + only the current month's SQLite shard (routine update)
"""
from __future__ import annotations

import argparse
import math
import json
import shutil
import sqlite3
import struct
import time
from datetime import datetime, timezone
from pathlib import Path

from forensics import DEFAULT_OUT_DIR, DEFAULT_SOURCE_DB
from forensics.insights import InsightBuilder
from forensics.metrics import ForensicAnalyzer, author_bucket_id
from forensics.shards import SHARD_EXT, build_monthly_shard


def _month_bounds_ms(ym: str) -> tuple[int, int]:
    y, m = int(ym[:4]), int(ym[5:7])
    start = datetime(y, m, 1, tzinfo=timezone.utc)
    if m == 12:
        end = datetime(y + 1, 1, 1, tzinfo=timezone.utc)
    else:
        end = datetime(y, m + 1, 1, tzinfo=timezone.utc)
    return int(start.timestamp() * 1000), int(end.timestamp() * 1000)


_TAG_BITS = {
    "modpet": 1,
    "bot": 4,
    "shill": 8,
    "troll": 16,
    "burner": 64,
    "campaign": 128,   # account used a copy-paste raid/campaign script
    "chain": 256,      # account is a link in a ban-evasion chain
}
_END_STATE_CODE = {"active": 0, "banned": 1, "muzzled": 2, "silent": 3}


def _pack_nibbles(vals: list[int], length: int) -> bytes:
    """Pack a bar array into 4-bit nibbles (0..15 normalized height, 2 bins per byte)."""
    arr = list(vals[:length]) + [0] * max(0, length - len(vals))
    mx = max(arr) if arr else 0
    if mx > 0:
        norm = [min(15, max(1, int(round(15.0 * v / mx)))) if v > 0 else 0 for v in arr]
    else:
        norm = [0] * length
    out = bytearray((length + 1) // 2)
    for i in range(0, length, 2):
        hi = norm[i]
        lo = norm[i + 1] if (i + 1) < length else 0
        out[i // 2] = (hi << 4) | lo
    return bytes(out)


def _write_table_bin(path: Path, all_by_vol: list[dict], n_weeks: int) -> int:
    """Write all profiled users as a compact Struct-of-Arrays binary file (PDW1)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    n = len(all_by_vol)

    def _build_dict(vals):
        d = {"": 0}
        arr = [""]
        for v in vals:
            s = v or ""
            if s not in d:
                d[s] = len(arr)
                arr.append(s)
        return d, arr

    day_map, days_arr = _build_dict([a.get("first_day", "") for a in all_by_vol] + [a.get("last_day", "") for a in all_by_vol])
    tier_map, tiers_arr = _build_dict([a.get("tier", "regular") for a in all_by_vol])
    tz_map, tzs_arr = _build_dict([a.get("tz", "") for a in all_by_vol])
    joined_map, joineds_arr = _build_dict([a.get("joined") or "" for a in all_by_vol])
    shill_map, shills_arr = _build_dict([a.get("shill_target", "") for a in all_by_vol])

    meta = {
        "days": days_arr,
        "tiers": tiers_arr,
        "tzs": tzs_arr,
        "joineds": joineds_arr,
        "shill_targets": shills_arr,
        "authors": [a["author"] for a in all_by_vol],
    }
    meta_bytes = json.dumps(meta, separators=(",", ":"), ensure_ascii=False).encode("utf-8")

    def _u8(vals): return struct.pack(f"<{n}B", *(max(0, min(255, int(v))) for v in vals))
    def _u16(vals): return struct.pack(f"<{n}H", *(max(0, min(65535, int(v))) for v in vals))
    def _i16(vals): return struct.pack(f"<{n}h", *(max(-32768, min(32767, int(v))) for v in vals))
    def _u32(vals): return struct.pack(f"<{n}I", *(max(0, min(4294967295, int(v))) for v in vals))
    def _i32(vals): return struct.pack(f"<{n}i", *(max(-2147483648, min(2147483647, int(v))) for v in vals))

    def _tmask(tags):
        m = 0
        for t in tags or ():
            m |= _TAG_BITS.get(t, 0)
        return m

    buf = bytearray()
    buf += b"PDW4"
    buf += struct.pack("<IHI", n, n_weeks, len(meta_bytes))
    buf += meta_bytes

    buf += _u8(tier_map[a.get("tier", "regular")] for a in all_by_vol)
    buf += _u16(_tmask(a.get("tags")) for a in all_by_vol)
    buf += _u8(_END_STATE_CODE.get(a.get("end_state", "active"), 0) for a in all_by_vol)
    buf += _u16(a.get("gone_days", 0) for a in all_by_vol)
    buf += _u16(a.get("gone_hours", (a.get("gone_days", 0) or 0) * 24) for a in all_by_vol)
    buf += _u16(day_map[a.get("first_day", "")] for a in all_by_vol)
    buf += _u16(day_map[a.get("last_day", "")] for a in all_by_vol)
    buf += _u32(a.get("posts", 0) for a in all_by_vol)
    buf += _u16(a.get("stickies", 0) for a in all_by_vol)
    buf += _u32(a.get("comments", 0) for a in all_by_vol)
    buf += _u16(round((a.get("cmts_per_day", 0) or 0) * 10) for a in all_by_vol)
    buf += _u16(round((a.get("actions_per_day", 0) or 0) * 10) for a in all_by_vol)
    buf += _u16(a.get("active_days", 1) for a in all_by_vol)
    buf += _i32(a.get("karma", 0) for a in all_by_vol)
    buf += _i16(round((a.get("avg_cmt_score", 0) or 0) * 10) for a in all_by_vol)
    buf += _u16(a.get("threads", 0) for a in all_by_vol)
    buf += _u16(a.get("removed", 0) for a in all_by_vol)
    buf += _u16(a.get("nuked", 0) for a in all_by_vol)
    buf += _u16(a.get("filter_rem", 0) for a in all_by_vol)
    buf += _u16(round((a.get("rem_rate", 0) or 0) * 10) for a in all_by_vol)
    buf += _u16(round((a.get("entropy", 0) or 0) * 1000) for a in all_by_vol)
    buf += _u8(a.get("sleep_gap", 0) for a in all_by_vol)
    buf += _u16(round((a.get("dup_pct", 0) or 0) * 10) for a in all_by_vol)
    buf += _u16(a.get("later_wins", 0) for a in all_by_vol)
    buf += _u16(a.get("fast_cmts", 0) for a in all_by_vol)
    buf += _u16(round((a.get("fast_rate", 0) or 0) * 10) for a in all_by_vol)
    buf += _u8(a.get("bot_score", 0) for a in all_by_vol)
    buf += _u8(a.get("rem_score", 0) for a in all_by_vol)
    buf += _u8(a.get("shill_score", 0) for a in all_by_vol)
    buf += _u16(a.get("passed_over", 0) for a in all_by_vol)
    buf += _u8(a.get("burner_score", 0) for a in all_by_vol)
    buf += _u16(round((a.get("burner_rank", 0) or 0) * 10) for a in all_by_vol)
    buf += _u16(joined_map[a.get("joined") or ""] for a in all_by_vol)
    buf += _u8(tz_map[a.get("tz", "")] for a in all_by_vol)
    buf += _u16(shill_map[a.get("shill_target", "")] for a in all_by_vol)
    buf += _u8(max(0, min(100, a.get("clock_cons", 0) or 0)) for a in all_by_vol)
    buf += _u8(max(0, min(100, a.get("sched_match", 0) or 0)) for a in all_by_vol)
    buf += _u8(max(0, min(200, (a.get("burst", 0) or 0) + 100)) for a in all_by_vol)
    buf += _u16(a.get("batch_posts", 0) or 0 for a in all_by_vol)
    buf += _u16(a.get("batch_1s", 0) or 0 for a in all_by_vol)

    # Nibble-packed 24h clocks (12 bytes/user) & weekly sparklines ((W+1)//2 bytes/user)
    for a in all_by_vol:
        buf += _pack_nibbles(a.get("hours_24", []), 24)
    for a in all_by_vol:
        buf += _pack_nibbles(a.get("weekly", []), n_weeks)

    path.write_bytes(buf)
    return len(buf)


def _djb2_bucket(name: str) -> str:
    # Same hash as the frontend's authorHashBucket() and metrics.author_bucket_id()
    return author_bucket_id(name)


def _build_x_rundowns(posts: dict, tier_of: dict[str, str], min_posts: int = 3) -> dict[str, dict]:
    """Per-@handle rundown of the posts that link to it (so the UI never sends users to x.com)."""
    by_h: dict[str, list[dict]] = {}
    for p in posts.values():
        h = p.get("x_handle")
        if h:
            by_h.setdefault(h, []).append(p)
    n_all = max(1, len(posts))
    site_sticky = sum(1 for p in posts.values() if p["is_stickied"]) / n_all

    def mini(p: dict) -> dict:
        return {
            "id": p["id"], "uuid": p["uuid"], "month": p["month"], "day": p["day"],
            "title": (p["title"] or "")[:180], "author": p["author"], "tier": tier_of.get(p["author"], "regular"),
            "score": p["peak_score"], "cmts": p["peak_comments"], "sticky": bool(p["is_stickied"]),
            "removed": bool(p["is_removed"]),
        }

    out: dict[str, dict] = {}
    for h, ps in by_h.items():
        if len(ps) < min_posts:
            continue
        ps.sort(key=lambda p: p["created_ms"])
        authors: dict[str, list[int]] = {}
        months: dict[str, int] = {}
        for p in ps:
            st = authors.setdefault(p["author"], [0, 0])
            st[0] += 1
            st[1] += 1 if p["is_stickied"] else 0
            months[p["month"]] = months.get(p["month"], 0) + 1
        scores = sorted(p["peak_score"] for p in ps)
        stickies = sum(1 for p in ps if p["is_stickied"])
        top_auth = sorted(authors.items(), key=lambda kv: (-kv[1][0], kv[0]))[:15]
        out[h] = {
            "handle": h,
            "posts": len(ps),
            "stickies": stickies,
            "sticky_pct": round(100 * stickies / len(ps), 1),
            "sticky_x_site": round((stickies / len(ps)) / max(1e-9, site_sticky), 2),
            "avg_score": round(sum(scores) / len(scores), 1),
            "med_score": scores[len(scores) // 2],
            "first_day": ps[0]["day"],
            "last_day": ps[-1]["day"],
            "unique_authors": len(authors),
            "authors": [
                {"author": a, "tier": tier_of.get(a, "regular"), "posts": n, "stickies": s}
                for a, (n, s) in top_auth
            ],
            "months": months,
            "top_posts": [mini(p) for p in sorted(ps, key=lambda p: -p["peak_score"])[:15]],
            "recent_posts": [mini(p) for p in ps[-10:][::-1]],
        }
    return out


def _emerging_now(nar: dict, win: int = 14) -> list[tuple[dict, float, int]]:
    """Topics rising over the last `win` days vs the 8 weeks before. Same rule as isRising() in
    docs/js/views/narratives.js: small topics that at least doubled, or big ones with a large,
    significant (Poisson z >= 5) rise. Sorted by z."""
    items = nar.get("day_items") or []
    n = len(items)
    if n < win + 14:
        return []
    start, b_start = n - win, max(0, n - win - 56)
    r_items, b_items = sum(items[start:]), sum(items[b_start:start])
    min_hits = round(25 * math.sqrt(win / 14))
    out = []
    for t in nar["terms"]:
        dc = t.get("day_counts") or []
        r, b = sum(dc[start:]), sum(dc[b_start:start])
        if not r_items or not b_items:
            continue
        surge = (r / r_items) / ((b + 1) / b_items)
        exp = b * r_items / b_items
        z = (r - exp) / math.sqrt(exp + 4)
        if (surge >= 2 and r >= min_hits) or (z >= 5 and r - exp >= 30 and surge >= 1.25):
            out.append((z, t, round(surge, 1), r))
    out.sort(key=lambda x: -x[0])
    return [(t, sg, r) for _, t, sg, r in out]


_X_DOMAINS = {"twitter.com", "x.com", "mobile.twitter.com", "www.twitter.com", "www.x.com", "fxtwitter.com", "vxtwitter.com", "nitter.net"}


def _post_mix(posts: dict, tier_of: dict) -> dict:
    """Where posts come from and who writes them: share of tweets/images/text, poster concentration."""
    n = max(1, len(posts))
    kinds = {"x": 0, "image": 0, "text": 0, "video": 0, "web": 0}
    st_kinds = dict.fromkeys(kinds, 0)
    by_author: dict[str, int] = {}
    for p in posts.values():
        d = (p.get("domain") or "").lower()
        if d in _X_DOMAINS:
            k = "x"
        elif d.startswith("media.") and (d.endswith("scored.co") or d.endswith("patriots.win")):
            k = "image"
        elif not d or d == "self":
            k = "text"
        elif any(v in d for v in ("youtube.", "youtu.be", "rumble.", "bitchute.")):
            k = "video"
        else:
            k = "web"
        kinds[k] += 1
        if p.get("is_stickied"):
            st_kinds[k] += 1
        a = p.get("author") or ""
        if a and a != "[unknown]":
            by_author[a] = by_author.get(a, 0) + 1
    n_st = max(1, sum(st_kinds.values()))
    ranked = sorted(by_author.items(), key=lambda kv: -kv[1])
    tot_a = max(1, sum(by_author.values()))
    top50 = ranked[:50]
    flagged = sum(1 for a, _ in top50 if tier_of.get(a) in ("modpet", "bot", "shill", "troll", "burner"))
    return {
        "pct": {k: round(100 * v / n, 1) for k, v in kinds.items()},
        "sticky_pct": {k: round(100 * v / n_st, 1) for k, v in st_kinds.items()},
        "posters": len(by_author),
        "top10_share": round(100 * sum(c for _, c in ranked[:10]) / tot_a, 1),
        "top50_share": round(100 * sum(c for _, c in top50) / tot_a, 1),
        "top50_flagged": flagged,
    }


def _write_json(path: Path, obj: object) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(obj, separators=(",", ":"), ensure_ascii=False)
    path.write_text(text, encoding="utf-8")
    return len(text.encode("utf-8"))


def main() -> None:
    ap = argparse.ArgumentParser(description="Build pdw3 static shards from pdw2 patriots.db")
    ap.add_argument("--db", type=Path, default=DEFAULT_SOURCE_DB, help="Source patriots.db path")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR, help="Output data directory")
    ap.add_argument("--skip-shards", action="store_true", help="Skip building monthly .sqlite shards")
    ap.add_argument(
        "--shards",
        default="all",
        help="Which monthly shards to rebuild: all (default), latest, or a comma list like 2026-11,2026-12. "
        "Untouched months keep their existing .sqlite files (keeps git history small).",
    )
    args = ap.parse_args()

    t0 = time.time()
    src_size = args.db.stat().st_size
    print(f"pdw3 build | source={args.db} ({src_size / 1e6:.1f} MB) -> {args.out}")

    conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    conn.execute("PRAGMA temp_store=MEMORY")
    conn.execute("PRAGMA cache_size=-128000")
    conn.execute("PRAGMA mmap_size=536870912")

    analyzer = ForensicAnalyzer(conn)
    analyzer.load_base()
    analyzer.compute_privileges_and_jumps()
    cdata = analyzer.scan_comments_and_spikes()
    authors = analyzer.build_author_profiles(cdata)
    insights = InsightBuilder(conn, analyzer, cdata).run()
    ib_counts = insights.pop("_author_counts")
    # Repost-race favoritism: an account whose later reposts take the sticky from a live original
    # at >= 2x the everyone-else rate (binomial z >= 3, 10+ wins) is also a sticky favorite.
    race_base = (insights["sticky"]["races"]["tier_rates"]["other"]["win_rate"] or 0) / 100
    for a in authors:
        nm = a["author"]
        a["later_wins"] = ib_counts["later_wins"].get(nm, 0)
        a["later_attempts"] = ib_counts["later_attempts"].get(nm, 0)
        a["passed_over"] = ib_counts["passed_over"].get(nm, 0)
        camp = ib_counts["campaign_of"].get(nm)
        chain = ib_counts["chain_of"].get(nm)
        tags = list(a.get("tags", []))
        lw, la = a["later_wins"], a["later_attempts"]
        if race_base and la and a.get("tier") not in ("mod", "admin", "modpet") and "modpet" not in tags:
            zr = (lw - la * race_base) / math.sqrt(la * race_base * (1 - race_base))
            if lw >= 10 and zr >= 3 and lw / la >= 2 * race_base:
                if a.get("tier") in ("bot", "shill", "troll", "burner") and a["tier"] not in tags:
                    tags.insert(0, a["tier"])
                a["tier"] = "modpet"
                analyzer.priv_map[nm] = "modpet"
                a.setdefault("power_reasons", []).append(
                    f"modpet: reposts won the sticky {lw}/{la} times ({100 * lw / la:.1f}% vs {100 * race_base:.1f}% norm)"
                )
        if camp is not None:
            a["campaigns"] = sorted(camp)
            tags.append("campaign")
        if chain is not None:
            a["chain"] = chain
            tags.append("chain")
        a["tags"] = tags

    months = sorted({p["month"] for p in analyzer.posts.values()})
    shard_meta: list[dict] = []
    db_dir = args.out / "db"

    if args.skip_shards:
        rebuild: set[str] = set()
    elif args.shards == "all":
        rebuild = set(months)
    elif args.shards == "latest":
        rebuild = set(months[-1:])
    else:
        rebuild = {m.strip() for m in args.shards.split(",") if m.strip()}
    if rebuild:
        print(f"Building {len(rebuild)} of {len(months)} trimmed monthly SQLite shards: {', '.join(sorted(rebuild))}")
    for ym in months:
        p = db_dir / f"{ym}{SHARD_EXT}"
        if ym in rebuild or not p.exists() and not args.skip_shards:
            ts = time.time()
            s_ms, e_ms = _month_bounds_ms(ym)
            meta = build_monthly_shard(
                conn,
                ym,
                s_ms,
                e_ms,
                db_dir,
                flagged_post_ids=analyzer.flagged_post_ids_by_month.get(ym),
            )
            print(
                f"  {ym}{SHARD_EXT}: {meta['size_bytes']/1e6:5.1f} MB | "
                f"posts={meta['posts']:,} snaps={meta['post_snapshots']:,} "
                f"cmts={meta['comments']:,} ({time.time()-ts:.1f}s)"
            )
        else:
            meta = {"month": ym, "path": f"data/db/{ym}{SHARD_EXT}", "size_bytes": p.stat().st_size if p.exists() else 0}
        # When the shard was built: posts newer than this aren't in it yet (shown by the post drawer)
        meta["built_ms"] = int(p.stat().st_mtime * 1000) if p.exists() else 0
        shard_meta.append(meta)

    exports = analyzer.build_exports(cdata, shard_meta)
    exports["core"]["source_db_bytes"] = src_size
    insights["moderation"]["removal_by_age"] = exports["ops"].get("removal_by_age")
    # Removal rate by user type (primary tier), from the author profiles
    tier_rem: dict[str, list[int]] = {}
    for a in authors:
        tr = tier_rem.setdefault(a.get("tier", "regular"), [0, 0, 0, 0])
        tr[0] += 1
        tr[1] += a.get("comments", 0)
        tr[2] += a.get("removed", 0)
        tr[3] += a.get("nuked", 0)
    insights["moderation"]["by_tier"] = sorted(
        (
            {"tier": t, "accounts": v[0], "comments": v[1], "removed": v[2], "nuked": v[3],
             "rate": round(100 * v[2] / v[1], 2) if v[1] else 0.0}
            for t, v in tier_rem.items()
        ),
        key=lambda r: -r["rate"],
    )
    # Who produces the most activity overall (posts + comments), for Community > Voice Concentration
    tot_act = max(1, sum(a.get("posts", 0) + a.get("comments", 0) for a in authors))
    insights["community"]["top_voices"] = [
        {"author": a["author"], "tier": a.get("tier", "regular"), "posts": a.get("posts", 0),
         "comments": a.get("comments", 0), "active_days": a.get("active_days", 0),
         "share": round(100 * (a.get("posts", 0) + a.get("comments", 0)) / tot_act, 2)}
        for a in sorted(authors, key=lambda a: -(a.get("posts", 0) + a.get("comments", 0)))[:40]
    ]
    insights["moderation"]["removal_sources"] = exports["ops"].get("removal_sources")
    exports["domains"]["trends"] = insights.pop("source_trends")
    st, cp = insights["sticky"], insights["campaigns"]
    post_mix = _post_mix(analyzer.posts, analyzer.priv_map)
    nar = exports["narratives"]
    nar_days = nar.get("days") or []
    emerging_now = _emerging_now(nar)[:12]
    exports["core"]["headlines"] = {
        "post_mix": post_mix,
        # Same rule as the Narrative Pulse Emerging tab (last 14 days vs the 8 weeks before)
        "emerging": {
            "from": nar_days[-14] if len(nar_days) >= 14 else (nar_days[0] if nar_days else ""),
            "to": nar_days[-1] if nar_days else "",
            "terms": [
                {"term": t["term"], "category": t["category"], "surge": sg, "recent": r}
                for t, sg, r in emerging_now
            ],
        },
        "sticky_multiplier": st["value"]["multiplier"],
        "sticky_med12": st["value"]["med12_stickied"],
        "never_med12": st["value"]["med12_never"],
        "median_score_before_sticky": st["timing"]["median_score_before"],
        "races_with_sticky": st["races"]["with_sticky"],
        "race_outcome": st["races"]["outcome"],
        "race_tier_rates": st["races"]["tier_rates"],
        "modpet_share": st["concentration"]["modpet_share"],
        "modpet_post_share": st["concentration"]["modpet_post_share"],
        "modpets": st["concentration"]["modpets"],
        "campaigns": cp["summary"],
        "name_stats": cp["name_stats"],
        "reply_targets": insights["moderation"]["reply_targets"],
    }

    # Compact & paginate authors into small shards for ultra-low-bandwidth browsing!
    compact_authors = []
    for a in authors:
        ca = {k: v for k, v in a.items() if v not in (None, "", [])}
        compact_authors.append(ca)

    # Sort All Users by total activity (posts + comments) descending for paginated browsing
    all_by_vol = sorted(
        compact_authors,
        key=lambda a: (a.get("posts", 0) + a.get("comments", 0), a.get("stickies", 0)),
        reverse=True,
    )
    page_size = 100
    num_pages = (len(all_by_vol) + page_size - 1) // page_size

    json_bytes = 0
    json_bytes += _write_json(args.out / "core.json", exports["core"])
    json_bytes += _write_json(args.out / "narratives.json", exports["narratives"])
    json_bytes += _write_json(args.out / "domains.json", exports["domains"])
    json_bytes += _write_json(args.out / "posts_hub.json", exports["posts_hub"])
    # Compact searchable index of all viral (score >= 200) & stickied post titles (~1.2 MB gz)
    pt_months = sorted({p["month"] for p in analyzer.posts.values()})
    pt_m_idx = {m: i for i, m in enumerate(pt_months)}
    pt_rows = [
        [
            p["id"],
            p["uuid"] or "",
            pt_m_idx[p["month"]],
            (p["title"] or "")[:120],
            p["peak_score"] or 0,
            p["peak_comments"] or 0,
            1 if p["is_stickied"] else 0,
        ]
        for p in sorted(analyzer.posts.values(), key=lambda x: -(x["peak_score"] or 0))
        if (p["peak_score"] or 0) >= 200 or p["is_stickied"]
    ]
    json_bytes += _write_json(args.out / "post_titles.json", {"months": pt_months, "rows": pt_rows})
    json_bytes += _write_json(args.out / "comments_hub.json", exports["comments_hub"])
    json_bytes += _write_json(args.out / "ops.json", exports["ops"])
    for key in ("sticky", "campaigns", "moderation", "dynamics", "community"):
        json_bytes += _write_json(args.out / f"{key}.json", insights[key])

    # Clean up legacy clique_exchanges.json & old fragmented author pagination folders
    for old_p in (args.out / "clique_exchanges.json", args.out / "authors.json"):
        if old_p.exists():
            old_p.unlink()

    authors_dir = args.out / "authors"
    for old_sub in ("pages", "sorted"):
        sub_p = authors_dir / old_sub
        if sub_p.exists():
            shutil.rmtree(sub_p)
    for old_f in ("index.json", "table.json", "modpet.json", "manip.json", "shadow.json", "power.json", "bots_shills.json", "trolls.json", "burners.json"):
        fp = authors_dir / old_f
        if fp.exists():
            fp.unlink()

    # Modernized binary columnar table.bin (Struct-of-Arrays + 4-bit nibble sparklines + dictionaries + bitmask)
    # Powers User Directory, Bots & Shills, Burners, Top Commenters, Removals, Turnover & Quick Search in ONE ~250 KB gz fetch!
    n_weeks = len(exports["core"].get("weeks", []))
    json_bytes += _write_table_bin(authors_dir / "table.bin", all_by_vol, n_weeks)

    # Tiny lazy reasons.json map ONLY for flagged users (replaces duplicate bots_shills/burners/trolls shards!)
    reasons_map = {}
    for a in all_by_vol:
        br = " · ".join(a.get("bot_reasons", []))
        sr = " · ".join(a.get("shill_reasons", []))
        lr = " · ".join(a.get("burner_reasons", []))
        # Go-to copy-paste ("Nx: text") for accounts with notable duplicate text
        rp = f'{a["repeat_count"]}×: {a["repeat_text"]}' if a.get("dup_pct", 0) >= 14 and a.get("repeat_text") else ""
        if br or sr or lr or rp:
            reasons_map[a["author"]] = [br, sr, lr, rp]
    json_bytes += _write_json(authors_dir / "reasons.json", reasons_map)

    # 512 hash buckets for single-user drawer lookups (~20 KB raw each)
    if (authors_dir / "by_hash").exists():
        shutil.rmtree(authors_dir / "by_hash")
    hash_buckets: dict[str, dict[str, dict]] = {}
    for a in compact_authors:
        bk = _djb2_bucket(a["author"])
        hash_buckets.setdefault(bk, {})[a["author"]] = a
    for bk, bmap in hash_buckets.items():
        json_bytes += _write_json(authors_dir / "by_hash" / f"{bk}.json", bmap)

    # @X handle rundowns, hashed into 512 buckets (lower-cased handle) for the in-app handle drawer
    tier_of = {a["author"]: a.get("tier", "regular") for a in authors}
    x_runs = _build_x_rundowns(analyzer.posts, tier_of)
    x_buckets: dict[str, dict[str, dict]] = {}
    for h, rd in x_runs.items():
        x_buckets.setdefault(_djb2_bucket(h), {})[h] = rd
    x_dir = args.out / "x"
    if x_dir.exists():
        shutil.rmtree(x_dir)
    for bk, bmap in x_buckets.items():
        json_bytes += _write_json(x_dir / f"{bk}.json", bmap)
    print(f"  X handle rundowns: {len(x_runs):,} handles in {len(x_buckets)} buckets")

    for ym, mb in exports["months"].items():
        json_bytes += _write_json(args.out / "months" / f"{ym}.json", mb)

    for day, dd in exports["days"].items():
        json_bytes += _write_json(args.out / "days" / f"{day}.json", dd)

    # Clean old 1-char author_top buckets before writing 64 small 2-char buckets
    at_dir = args.out / "author_top"
    if at_dir.exists():
        shutil.rmtree(at_dir)
    for b_id, bucket_data in exports.get("author_top_buckets", {}).items():
        json_bytes += _write_json(at_dir / f"{b_id}.json", bucket_data)

    shard_bytes = sum(m["size_bytes"] for m in shard_meta)
    total_out = json_bytes + shard_bytes
    elapsed = time.time() - t0
    print("\n=== BUILD COMPLETE ===")
    print(f"Source DB:      {src_size / 1e6:7.1f} MB")
    print(f"JSON shards:    {json_bytes / 1e6:7.1f} MB ({len(exports['days'])} days, {len(exports['months'])} months, {len(authors):,} authors)")
    print(f"SQLite shards:  {shard_bytes / 1e6:7.1f} MB ({len(shard_meta)} monthly shards)")
    print(f"Total output:   {total_out / 1e6:7.1f} MB ({100.0 * total_out / src_size:.1f}% of original)")
    print(f"Elapsed:        {elapsed:.1f}s")
    conn.close()


if __name__ == "__main__":
    main()
