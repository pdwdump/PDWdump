#!/usr/bin/env python3
"""Build trimmed SQLite shards + precomputed JSON shards for pdw3 GitHub Pages.

Usage:
    python3 build.py
    python3 build.py --db /home/kai/Code/pdw2/patriots.db --out docs/data
    python3 build.py --skip-shards   # fast JSON-only rebuild
"""
from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
import struct
import time
from datetime import datetime, timezone
from pathlib import Path

from forensics import DEFAULT_OUT_DIR, DEFAULT_SOURCE_DB
from forensics.insights import InsightBuilder
from forensics.metrics import ForensicAnalyzer
from forensics.shards import build_monthly_shard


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
    buf += b"PDW2"
    buf += struct.pack("<IHI", n, n_weeks, len(meta_bytes))
    buf += meta_bytes

    buf += _u8(tier_map[a.get("tier", "regular")] for a in all_by_vol)
    buf += _u16(_tmask(a.get("tags")) for a in all_by_vol)
    buf += _u8(_END_STATE_CODE.get(a.get("end_state", "active"), 0) for a in all_by_vol)
    buf += _u16(a.get("gone_days", 0) for a in all_by_vol)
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

    # Nibble-packed 24h clocks (12 bytes/user) & weekly sparklines ((W+1)//2 bytes/user)
    for a in all_by_vol:
        buf += _pack_nibbles(a.get("hours_24", []), 24)
    for a in all_by_vol:
        buf += _pack_nibbles(a.get("weekly", []), n_weeks)

    path.write_bytes(buf)
    return len(buf)


def _djb2_bucket(name: str) -> str:
    h = 5381
    for ch in name:
        h = ((h * 33) + ord(ch)) & 0xFFFFFFFF
    return f"{h & 0x3F:02x}"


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
    for a in authors:
        nm = a["author"]
        a["later_wins"] = ib_counts["later_wins"].get(nm, 0)
        a["later_attempts"] = ib_counts["later_attempts"].get(nm, 0)
        a["passed_over"] = ib_counts["passed_over"].get(nm, 0)
        camp = ib_counts["campaign_of"].get(nm)
        chain = ib_counts["chain_of"].get(nm)
        tags = list(a.get("tags", []))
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

    if not args.skip_shards:
        print(f"Building {len(months)} trimmed monthly SQLite shards...")
        for ym in months:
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
            shard_meta.append(meta)
            print(
                f"  {ym}.sqlite: {meta['size_bytes']/1e6:5.1f} MB | "
                f"posts={meta['posts']:,} snaps={meta['post_snapshots']:,} "
                f"cmts={meta['comments']:,} spikes={meta['comment_spikes']:,} ({time.time()-ts:.1f}s)"
            )
    else:
        for ym in months:
            p = db_dir / f"{ym}.sqlite"
            shard_meta.append(
                {
                    "month": ym,
                    "path": f"data/db/{ym}.sqlite",
                    "size_bytes": p.stat().st_size if p.exists() else 0,
                }
            )

    exports = analyzer.build_exports(cdata, shard_meta)
    exports["core"]["source_db_bytes"] = src_size
    insights["moderation"]["removal_by_age"] = exports["ops"].get("removal_by_age")
    insights["moderation"]["removal_sources"] = exports["ops"].get("removal_sources")
    exports["domains"]["trends"] = insights.pop("source_trends")
    st, cp = insights["sticky"], insights["campaigns"]
    exports["core"]["headlines"] = {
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
        if br or sr or lr:
            reasons_map[a["author"]] = [br, sr, lr]
    json_bytes += _write_json(authors_dir / "reasons.json", reasons_map)

    # 64 hash buckets for single-user drawer lookups (~95 KB raw / ~12 KB gz each)
    hash_buckets: dict[str, dict[str, dict]] = {}
    for a in compact_authors:
        bk = _djb2_bucket(a["author"])
        hash_buckets.setdefault(bk, {})[a["author"]] = a
    for bk, bmap in hash_buckets.items():
        json_bytes += _write_json(authors_dir / "by_hash" / f"{bk}.json", bmap)

    for ym, mb in exports["months"].items():
        json_bytes += _write_json(args.out / "months" / f"{ym}.json", mb)

    for day, dd in exports["days"].items():
        json_bytes += _write_json(args.out / "days" / f"{day}.json", dd)

    # Clean old 1-char author_top buckets before writing 64 small 2-char buckets
    at_dir = args.out / "author_top"
    if at_dir.exists():
        for old_f in at_dir.glob("?.json"):
            old_f.unlink()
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
