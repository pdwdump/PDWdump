"""Shared forensic constants and thresholds for pdw3."""
from __future__ import annotations

from pathlib import Path

DEFAULT_SOURCE_DB = Path("/home/kai/Code/pdw2/patriots.db")
DEFAULT_OUT_DIR = Path(__file__).resolve().parent.parent / "docs" / "data"

COMMUNITY = "TheDonald"
SCORE_STICKY_THRESHOLD = 300

# Authoritative, exact list of 24 moderators (case-sensitive).
# Used exclusively for 'mod' classification so stray API flags never mislabel users.
KNOWN_MODERATORS: set[str] = {
    "Doggos",
    "-f-b-i-",
    "hocuspocusfocusjeep",
    "danneskjold",
    "Thundercles",
    "PatriotsBot",
    "C",
    "RuprechtThaMonkeyBoy",
    "DickTick",
    "DatTrumpDoh",
    "philiphead",
    "Master_oYo",
    "ItsFunToSay-M-A-G-A",
    "NADSAQ",
    "GuerillaYourDreams",
    "kek-is-tan",
    "TrumpSRB",
    "Whenagain",
    "JoePlumber",
    "MAGAJuice",
    "Peperoni",
    "CerebralPimp",
    "Poobah",
    "Perun",
}

# Expanded comment text retention in monthly SQLite shards:
# Keep raw_content for score >= 3 on posts with peak_score >= 50 (or stickied),
# OR score >= 10 on any post, OR any moderator/removed comment.
COMMENT_TEXT_HIGH_POST_MIN_SCORE = 3
COMMENT_TEXT_HIGH_POST_THRESHOLD = 50
COMMENT_TEXT_ANY_POST_MIN_SCORE = 10

# Snapshot retention thresholds for posts in monthly SQLite shards
POST_SNAP_MIN_PEAK_SCORE = 100

# Comment velocity spike thresholds
COMMENT_SPIKE_MIN_DELTA = 15
COMMENT_SPIKE_MIN_DOWN_DELTA = 8
