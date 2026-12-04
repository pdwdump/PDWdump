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
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path

from forensics import DEFAULT_OUT_DIR, DEFAULT_SOURCE_DB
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
    json_bytes += _write_json(args.out / "clique_exchanges.json", exports["clique_exchanges"])

    # Remove legacy monolithic authors.json if present
    legacy_authors = args.out / "authors.json"
    if legacy_authors.exists():
        legacy_authors.unlink()

    # Paginated author shards
    authors_dir = args.out / "authors"
    names_index = [
        [a["author"], a.get("tier", "regular"), a.get("end_state", "active"), a.get("gone_days", 0)]
        for a in all_by_vol
    ]
    all_counts = {
        "all": len(all_by_vol),
        "active": sum(1 for a in all_by_vol if a.get("end_state", "active") == "active"),
        "banned": sum(1 for a in all_by_vol if a.get("end_state") == "banned"),
        "inactive": sum(1 for a in all_by_vol if a.get("end_state") in ("silent", "muzzled")),
    }
    json_bytes += _write_json(
        authors_dir / "index.json",
        {"total": len(all_by_vol), "page_size": page_size, "pages": num_pages, "counts": all_counts, "names": names_index},
    )
    for p_idx in range(num_pages):
        chunk = all_by_vol[p_idx * page_size : (p_idx + 1) * page_size]
        json_bytes += _write_json(authors_dir / "pages" / f"{p_idx}.json", chunk)

    # Dedicated small role/view shards so EVERY taxonomy badge is viewable in User Directory without downloading 6 MB!
    role_shards = {
        "modpet": [a for a in all_by_vol if a.get("tier") == "modpet" or "modpet" in a.get("tags", [])],
        "manip": [a for a in all_by_vol if a.get("tier") == "manip" or "manip" in a.get("tags", []) or a.get("vote_score", 0) >= 55],
        "shadow": [a for a in all_by_vol if a.get("tier") == "shadow" or "shadow" in a.get("tags", [])],
        "power": [a for a in all_by_vol if a.get("tier") == "power"],
        "bots_shills": [
            a for a in all_by_vol
            if a.get("tier") in ("bot", "shill")
            or any(t in ("bot", "shill") for t in a.get("tags", []))
            or a.get("bot_score", 0) >= 35
            or a.get("shill_score", 0) >= 25
            or a.get("dup_pct", 0) >= 14
            or a.get("sticky_snipes", 0) >= 6
            or (a.get("fast_cmts", 0) >= 15 and a.get("fast_rate", 0) >= 2.5)
        ],
        "trolls": [
            a for a in all_by_vol
            if a.get("tier") == "troll" or "troll" in a.get("tags", []) or a.get("rem_score", 0) >= 45 or a.get("removed", 0) >= 20
        ],
        "burners": [
            a for a in all_by_vol
            if a.get("tier") == "burner"
            or "burner" in a.get("tags", [])
            or a.get("burner_score", 0) >= 28
            or (a.get("end_state", "active") != "active" and a.get("posts", 0) + a.get("comments", 0) >= 350)
        ],
    }
    for r_key, r_list in role_shards.items():
        json_bytes += _write_json(authors_dir / f"{r_key}.json", r_list)

    # Pre-sorted global top-150 shards per column so clicking ANY column header in All Users sorts across ALL 6,396 users!
    sort_specs = {
        "bot_score": lambda a: (a.get("bot_score", 0), a.get("entropy", 0), a.get("comments", 0)),
        "rem_score": lambda a: (a.get("rem_score", 0), a.get("removed", 0)),
        "shill_score": lambda a: (a.get("shill_score", 0), a.get("posts", 0) + a.get("comments", 0)),
        "posts": lambda a: (a.get("posts", 0), a.get("stickies", 0)),
        "stickies": lambda a: (a.get("stickies", 0), a.get("posts", 0)),
        "comments": lambda a: (a.get("comments", 0), a.get("cmts_per_day", 0)),
        "cmts_per_day": lambda a: (a.get("cmts_per_day", 0), a.get("comments", 0)),
        "rem_rate": lambda a: (a.get("rem_rate", 0) if a.get("comments", 0) >= 25 else 0, a.get("removed", 0)),
        "vote_score": lambda a: (a.get("vote_score", 0), a.get("silent_boosts", 0) + a.get("flat_jumps", 0)),
    }
    for skey, sfn in sort_specs.items():
        top_sorted = sorted(compact_authors, key=sfn, reverse=True)[:150]
        json_bytes += _write_json(authors_dir / "sorted" / f"{skey}.json", top_sorted)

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
