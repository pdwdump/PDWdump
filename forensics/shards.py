"""Trimmed monthly SQLite shard builder for GitHub Pages + sql.js."""
from __future__ import annotations

import os
import sqlite3
from pathlib import Path

from . import (
    COMMENT_SPIKE_MIN_DELTA,
    COMMENT_SPIKE_MIN_DOWN_DELTA,
    COMMENT_TEXT_ANY_POST_MIN_SCORE,
    COMMENT_TEXT_HIGH_POST_MIN_SCORE,
    COMMENT_TEXT_HIGH_POST_THRESHOLD,
    KNOWN_MODERATORS,
    POST_SNAP_MIN_PEAK_SCORE,
)

# Shards are served as ".sqlite.png": GitHub Pages gzips most types (incl. octet-stream) and then
# applies HTTP Range offsets to the *compressed* stream, which breaks page-level SQLite reads.
# Images are served uncompressed, so byte ranges map 1:1 onto the database file.
SHARD_EXT = ".sqlite.png"

SHARD_SCHEMA = """
CREATE TABLE posts (
    id                 INTEGER PRIMARY KEY,
    uuid               TEXT,
    author             TEXT,
    title              TEXT,
    domain             TEXT,
    link               TEXT,
    flair              TEXT,
    created_ms         INTEGER,
    peak_score         INTEGER,
    peak_up            INTEGER,
    peak_down          INTEGER,
    peak_comments      INTEGER,
    is_stickied        INTEGER,
    first_sticky_ms    INTEGER,
    last_sticky_ms     INTEGER,
    sticky_obs         INTEGER,
    is_removed         INTEGER,
    is_deleted         INTEGER,
    is_moderator       INTEGER,
    is_admin           INTEGER,
    pro_tier           INTEGER
);

CREATE TABLE post_snapshots (
    post_id      INTEGER NOT NULL,
    observed_ms  INTEGER NOT NULL,
    score        INTEGER,
    comments     INTEGER,
    is_stickied  INTEGER,
    score_up     INTEGER,
    score_down   INTEGER,
    PRIMARY KEY (post_id, observed_ms)
);

CREATE TABLE comments (
    id             INTEGER NOT NULL,
    post_id        INTEGER NOT NULL,
    author         TEXT,
    score          INTEGER,
    score_up       INTEGER,
    score_down     INTEGER,
    created_ms     INTEGER,
    parent_id      INTEGER,
    is_removed     INTEGER,
    is_deleted     INTEGER,
    is_edited      INTEGER,
    removal_source TEXT,
    is_moderator   INTEGER,
    is_admin       INTEGER,
    pro_tier       INTEGER,
    raw_content    TEXT,
    -- Clustered by thread: a post's comments sit on adjacent pages, so the thread drawer
    -- reads a few contiguous HTTP Range chunks instead of one 4 KB page per comment.
    PRIMARY KEY (post_id, id)
) WITHOUT ROWID;

CREATE TABLE comment_spikes (
    comment_id    INTEGER NOT NULL,
    post_id       INTEGER,
    author        TEXT,
    t0_ms         INTEGER,
    t1_ms         INTEGER,
    score_before  INTEGER,
    score_after   INTEGER,
    delta_score   INTEGER,
    delta_down    INTEGER,
    PRIMARY KEY (comment_id, t1_ms)
);

CREATE TABLE users (
    name                TEXT PRIMARY KEY,
    joined_relative     TEXT,
    account_created_ms  INTEGER,
    post_score          INTEGER,
    comment_score       INTEGER
);
"""

SHARD_INDEXES = """
CREATE INDEX idx_posts_created ON posts(created_ms);
CREATE INDEX idx_posts_author  ON posts(author);
CREATE INDEX idx_posts_sticky  ON posts(is_stickied) WHERE is_stickied = 1;
CREATE INDEX idx_comments_author ON comments(author);
CREATE INDEX idx_comments_rem    ON comments(is_removed) WHERE is_removed = 1;
CREATE INDEX idx_spikes_post     ON comment_spikes(post_id);
"""


def build_monthly_shard(
    src: sqlite3.Connection,
    ym: str,
    start_ms: int,
    end_ms: int,
    out_dir: Path,
    flagged_post_ids: set[int] | None = None,
) -> dict:
    """Build one trimmed SQLite shard for month YYYY-MM.

    Returns dict with file path, size_bytes, and row counts.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    shard_path = out_dir / f"{ym}{SHARD_EXT}"
    tmp_path = out_dir / f"{ym}.sqlite.tmp"
    if tmp_path.exists():
        tmp_path.unlink()

    dst = sqlite3.connect(str(tmp_path))
    dst.execute("PRAGMA page_size = 4096")
    dst.execute("PRAGMA journal_mode = OFF")
    dst.execute("PRAGMA synchronous = OFF")
    dst.executescript(SHARD_SCHEMA)

    # 1. Fetch posts for this month + their aggregated snapshot stats
    post_rows = src.execute(
        """
        WITH mposts AS (
            SELECT id, uuid, author, title, domain, link, post_flair_text, created_ms,
                   is_removed, is_deleted, is_moderator, is_admin, pro_tier
            FROM posts
            WHERE created_ms >= ? AND created_ms < ?
        ),
        pstats AS (
            SELECT ps.post_id,
                   MAX(ps.score) AS peak_score,
                   MAX(ps.score_up) AS peak_up,
                   MAX(ps.score_down) AS peak_down,
                   MAX(ps.comments) AS peak_comments,
                   MAX(CASE WHEN ps.is_stickied = 1 THEN 1 ELSE 0 END) AS is_stickied,
                   MIN(CASE WHEN ps.is_stickied = 1 THEN ps.observed_ms END) AS first_sticky_ms,
                   MAX(CASE WHEN ps.is_stickied = 1 THEN ps.observed_ms END) AS last_sticky_ms,
                   SUM(CASE WHEN ps.is_stickied = 1 THEN 1 ELSE 0 END) AS sticky_obs
            FROM post_snapshots ps
            JOIN mposts mp ON mp.id = ps.post_id
            GROUP BY ps.post_id
        )
        SELECT mp.id, mp.uuid, mp.author, mp.title, mp.domain, mp.link, mp.post_flair_text,
               mp.created_ms,
               COALESCE(ps.peak_score, 0),
               ps.peak_up,
               ps.peak_down,
               COALESCE(ps.peak_comments, 0),
               COALESCE(ps.is_stickied, 0),
               ps.first_sticky_ms,
               ps.last_sticky_ms,
               COALESCE(ps.sticky_obs, 0),
               COALESCE(mp.is_removed, 0),
               COALESCE(mp.is_deleted, 0),
               COALESCE(mp.is_moderator, 0),
               COALESCE(mp.is_admin, 0),
               COALESCE(mp.pro_tier, 0)
        FROM mposts mp
        LEFT JOIN pstats ps ON ps.post_id = mp.id
        """,
        (start_ms, end_ms),
    ).fetchall()

    dst.executemany(
        "INSERT INTO posts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        post_rows,
    )

    # Track high-signal post IDs for snapshot retention, high-score posts (>=50) for comment text, & active authors
    keep_snap_posts: set[int] = set(flagged_post_ids or ())
    high_score_posts: set[int] = set()
    active_authors: set[str] = set()
    # Normalize is_moderator strictly to KNOWN_MODERATORS
    cleaned_post_rows = []
    for r in post_rows:
        pid, author, peak_score, is_stickied, is_rem = r[0], r[2], r[8], r[12], r[16]
        is_mod = 1 if author in KNOWN_MODERATORS else 0
        cleaned_post_rows.append((*r[:18], is_mod, r[19], r[20]))
        if author:
            active_authors.add(author)
        if is_stickied or is_rem or (peak_score or 0) >= POST_SNAP_MIN_PEAK_SCORE:
            keep_snap_posts.add(pid)
        if is_stickied or (peak_score or 0) >= COMMENT_TEXT_HIGH_POST_THRESHOLD:
            high_score_posts.add(pid)

    dst.execute("DELETE FROM posts")
    dst.executemany(
        "INSERT INTO posts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        cleaned_post_rows,
    )

    # 2. Compressed post_snapshots for high-signal posts (dedupe unchanged consecutive rows)
    snap_batch: list[tuple] = []
    if keep_snap_posts:
        # Query in chunks to stay well below SQLite variable limits
        pid_list = sorted(keep_snap_posts)
        chunk_size = 900
        for i in range(0, len(pid_list), chunk_size):
            chunk = pid_list[i : i + chunk_size]
            placeholders = ",".join("?" * len(chunk))
            rows = src.execute(
                f"""
                SELECT post_id, observed_ms, score, comments, is_stickied, score_up, score_down
                FROM post_snapshots
                WHERE post_id IN ({placeholders})
                ORDER BY post_id, observed_ms
                """,
                chunk,
            ).fetchall()
            # Deduplicate consecutive unchanged snapshots per post, always keeping first & last
            cur_pid = None
            prev_row = None
            last_kept_obs = None
            for row in rows:
                pid = row[0]
                if pid != cur_pid:
                    if prev_row is not None and prev_row[1] != last_kept_obs:
                        snap_batch.append(prev_row)
                    cur_pid = pid
                    snap_batch.append(row)
                    last_kept_obs = row[1]
                    prev_row = row
                    continue
                # Keep if score, comments, or is_stickied changed
                if (row[2], row[3], row[4]) != (prev_row[2], prev_row[3], prev_row[4]):
                    snap_batch.append(row)
                    last_kept_obs = row[1]
                prev_row = row
            if prev_row is not None and prev_row[1] != last_kept_obs:
                snap_batch.append(prev_row)

    if snap_batch:
        dst.executemany(
            "INSERT OR IGNORE INTO post_snapshots VALUES (?,?,?,?,?,?,?)",
            snap_batch,
        )

    # 3. Comments for this month: keep raw_content for score >= 3 on posts >= 50 pts (or stickied),
    #    OR score >= 10 on any post, OR any KNOWN_MODERATORS / removed comment.
    c_cur = src.execute(
        """
        SELECT id, post_id, author, score, score_up, score_down, created_ms,
               comment_parent_id,
               COALESCE(is_removed, 0),
               COALESCE(is_deleted, 0),
               COALESCE(is_edited, 0),
               removal_source,
               COALESCE(is_moderator, 0),
               COALESCE(is_admin, 0),
               COALESCE(pro_tier, 0),
               raw_content
        FROM comments
        WHERE created_ms >= ? AND created_ms < ?
        """,
        (start_ms, end_ms),
    )

    comment_count = 0
    while True:
        batch = c_cur.fetchmany(20000)
        if not batch:
            break
        comment_count += len(batch)
        out_batch = []
        for r in batch:
            pid = r[1]
            author = r[2]
            score = r[3] or 0
            is_rem = r[8]
            is_mod = 1 if author in KNOWN_MODERATORS else 0
            if author:
                active_authors.add(author)
            keep_text = (
                is_rem == 1
                or is_mod == 1
                or score >= COMMENT_TEXT_ANY_POST_MIN_SCORE
                or (score >= COMMENT_TEXT_HIGH_POST_MIN_SCORE and pid in high_score_posts)
            )
            out_batch.append(
                (
                    r[0], pid, author, r[3], r[4], r[5], r[6], r[7],
                    r[8], r[9], r[10], r[11], is_mod, r[13], r[14],
                    r[15] if keep_text else None,
                )
            )
        dst.executemany(
            "INSERT INTO comments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            out_batch,
        )

    # 4. Comment velocity spikes (from comment_snapshots for this month's comments)
    spike_rows = src.execute(
        """
        WITH mcs AS (
            SELECT cs.comment_id, c.post_id, c.author, cs.observed_ms,
                   cs.score, cs.score_down,
                   LAG(cs.observed_ms) OVER (PARTITION BY cs.comment_id ORDER BY cs.observed_ms) AS prev_ms,
                   LAG(cs.score)       OVER (PARTITION BY cs.comment_id ORDER BY cs.observed_ms) AS prev_score,
                   LAG(cs.score_down)  OVER (PARTITION BY cs.comment_id ORDER BY cs.observed_ms) AS prev_down
            FROM comment_snapshots cs
            JOIN comments c ON c.id = cs.comment_id
            WHERE c.created_ms >= ? AND c.created_ms < ?
        )
        SELECT comment_id, post_id, author, prev_ms, observed_ms,
               prev_score, score,
               (score - prev_score) AS delta_score,
               COALESCE(score_down - prev_down, 0) AS delta_down
        FROM mcs
        WHERE prev_score IS NOT NULL
          AND (observed_ms - prev_ms) <= 5400000
          AND (
              ABS(score - prev_score) >= ?
              OR COALESCE(score_down - prev_down, 0) >= ?
          )
        """,
        (start_ms, end_ms, COMMENT_SPIKE_MIN_DELTA, COMMENT_SPIKE_MIN_DOWN_DELTA),
    ).fetchall()

    if spike_rows:
        dst.executemany(
            "INSERT OR IGNORE INTO comment_spikes VALUES (?,?,?,?,?,?,?,?,?)",
            spike_rows,
        )

    # 5. Users active in this month (no raw_about!)
    user_count = 0
    if active_authors:
        u_list = sorted(active_authors)
        for i in range(0, len(u_list), 900):
            chunk = u_list[i : i + 900]
            placeholders = ",".join("?" * len(chunk))
            u_rows = src.execute(
                f"""
                SELECT name, joined_relative, account_created_ms, post_score, comment_score
                FROM users
                WHERE name IN ({placeholders})
                """,
                chunk,
            ).fetchall()
            user_count += len(u_rows)
            dst.executemany("INSERT OR IGNORE INTO users VALUES (?,?,?,?,?)", u_rows)

    dst.executescript(SHARD_INDEXES)
    dst.commit()
    dst.execute("VACUUM")
    dst.close()

    os.replace(tmp_path, shard_path)
    size_bytes = shard_path.stat().st_size
    return {
        "month": ym,
        "path": f"data/db/{ym}{SHARD_EXT}",
        "size_bytes": size_bytes,
        "posts": len(post_rows),
        "post_snapshots": len(snap_batch),
        "comments": comment_count,
        "comment_spikes": len(spike_rows),
        "users": user_count,
    }
