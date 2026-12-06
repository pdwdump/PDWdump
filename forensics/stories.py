"""Auto-discovered news stories for the Narrative Pulse.

Every build mines post titles for specific names and phrases that burst (a person, a trial, a
place, a bill) instead of relying on a hand-written topic list, so new stories show up on their own.
Related phrases that appear in the same titles ("Lindsay Clancy", "holdout juror", "Clancy trial")
are grouped into one story.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict

_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9'\-]*[A-Za-z0-9]")

# Function words, headline filler and board boilerplate: never a story on their own.
_STOP = set(
    """
a an the and or but if of to in on at by for with from as is are was were be been being it its this that these
those he she they we you i me my our your his her their them us not no yes do does did done have has had will
would can could should may might must just than then so too very more most less all any some about into over
after before up down out off again new now get gets got says say said one two three first last make made like what
who why how when where which while here there also via even still back only amid video watch breaking update thread
don doesn isn wasn aren won didn can't won't don't it's that's he's she's they're we're you're i'm let's
year years day days week weeks month months today tonight yesterday tomorrow time times people man woman men women
just know think want need going goes went come comes came see seen look looks take takes took give gives gave tell
told call called calls report reports reported story news live full clip post posts official officially
big good bad best worst great real really right left way thing things lot every never ever always much many
another other others own same such each both few several next former latest late early
fifth second third free top end set use used dead killed shot arrested charged
governor-elect president-elect mayor-elect reinstates
""".split()
)
# Calendar words burst every year without being a story.
_CALENDAR = set(
    """
january february march april may june july august september october november december
jan feb mar apr jun jul aug sep sept oct nov dec
monday tuesday wednesday thursday friday saturday sunday weekend
christmas thanksgiving halloween easter fireworks independence memorial labor veterans
holiday holidays new-year
""".split()
)


def _tokens(title: str) -> list[tuple[str, bool, str]]:
    """(lowercased token, written capitalized, as written) triples; possessives folded."""
    out = []
    for m in _TOKEN.finditer(title):
        t = m.group(0)
        if t.endswith("'s") or t.endswith("’s"):
            t = t[:-2]
        elif len(t) > 2 and t[-1] in "sS" and t[-2].isdigit():
            t = t[:-1]  # AR-15s -> AR-15
        out.append((t.lower(), t[:1].isupper(), t))
    return out


def discover_stories(
    posts: dict,
    min_titles: int = 45,
    max_stories: int = 80,
    known_words: set[str] | None = None,
    recent_min_titles: int = 18,
) -> list[dict]:
    """Return story dicts: {label, names, phrases, titles, peak_week, burst}."""
    week_tot: Counter[str] = Counter()
    gram_weeks: dict[str, Counter[str]] = defaultdict(Counter)
    gram_titles: dict[str, list[int]] = defaultdict(list)
    gram_caps: Counter[str] = Counter()
    gram_seen: Counter[str] = Counter()
    gram_form: dict[str, Counter[str]] = defaultdict(Counter)
    post_ids: list[int] = []

    for pid, p in posts.items():
        title = p.get("title") or ""
        if not title:
            continue
        wk = p["week"]
        week_tot[wk] += 1
        idx = len(post_ids)
        post_ids.append(pid)
        letters = [c for c in title if c.isalpha()]
        shouty = bool(letters) and sum(c.isupper() for c in letters) / len(letters) > 0.6
        title_case = False
        toks = _tokens(title)
        if toks:
            title_case = sum(1 for _, cap, _r in toks if cap) / len(toks) > 0.7
        grams: dict[str, tuple[bool, str]] = {}
        for i, (w, cap, raw) in enumerate(toks):
            if w in _STOP or w in _CALENDAR or len(w) < 3 or w.isdigit():
                continue
            grams.setdefault(w, (cap, raw))
            if i + 1 < len(toks):
                w2, cap2, raw2 = toks[i + 1]
                if w2 not in _STOP and w2 not in _CALENDAR and len(w2) >= 3 and not w2.isdigit():
                    grams.setdefault(f"{w} {w2}", (cap and cap2, f"{raw} {raw2}"))
        for g, (cap, raw) in grams.items():
            gram_weeks[g][wk] += 1
            gram_titles[g].append(idx)
            if not shouty and not title_case:
                # Capitalization only tells us something in sentence-case titles.
                gram_seen[g] += 1
                gram_caps[g] += 1 if cap else 0
            if not shouty and cap:
                gram_form[g][raw] += 1

    weeks = sorted(week_tot)
    if len(weeks) < 6:
        return []

    # 1. Bursty, proper-noun grams
    cands: dict[str, dict] = {}
    for g, wc in gram_weeks.items():
        n = sum(wc.values())
        if n < recent_min_titles:
            continue
        rates = [10000.0 * wc.get(w, 0) / week_tot[w] for w in weeks]
        srt = sorted(rates)
        med = srt[len(srt) // 2]
        pk_i = max(range(len(rates)), key=lambda i: rates[i])
        # Smaller stories still count while they're new (peaking in the last 3 weeks), so the
        # Emerging list sees them before they reach the full-archive threshold.
        if n < min_titles and pk_i < len(weeks) - 3:
            continue
        window = sum(wc.get(weeks[j], 0) for j in range(max(0, pk_i - 1), min(len(weeks), pk_i + 2)))
        burst_share = window / n
        spike = rates[pk_i] / (med + 2.0)
        if spike < 8 or burst_share < 0.4:
            continue
        seen = gram_seen[g]
        if seen >= 15 and gram_caps[g] / seen < 0.6:
            continue  # mostly lowercase in normal sentences: a common word, not a name
        if n < min_titles and " " not in g and (seen < 8 or gram_caps[g] / seen < 0.75):
            continue  # small new single words need clear proper-noun evidence ("Reinstates" doesn't)
        cands[g] = {"n": n, "peak_i": pk_i, "burst": burst_share}

    # 2. Group grams that share titles into stories (union-find on co-occurrence)
    parent = {g: g for g in cands}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    title_cands: dict[int, list[str]] = defaultdict(list)
    for g in cands:
        for t in gram_titles[g]:
            title_cands[t].append(g)
    pair: Counter[tuple[str, str]] = Counter()
    for gs in title_cands.values():
        if len(gs) > 1:
            gs = sorted(gs)
            for i in range(len(gs)):
                for j in range(i + 1, len(gs)):
                    pair[(gs[i], gs[j])] += 1
    bigram_cands = [g for g in cands if " " in g]
    in_bigrams: dict[str, list[str]] = defaultdict(list)
    for b in bigram_cands:
        for w in b.split():
            in_bigrams[w].append(b)
    for (a, b), c in pair.items():
        if abs(cands[a]["peak_i"] - cands[b]["peak_i"]) > 2:
            continue
        uni, bi = (a, b) if " " not in a and " " in b else (b, a) if " " not in b and " " in a else (None, None)
        if uni and uni in bi.split():
            # A name shared by several stories ("graham": Lindsey Graham, Graham Platner) only joins
            # one if it's mostly that story; an unshared one ("massie") always joins.
            if len(in_bigrams[uni]) == 1 or c >= 0.6 * cands[uni]["n"]:
                parent[find(a)] = find(b)
        elif uni is None and " " not in a and " " not in b:
            if c >= 0.5 * max(cands[a]["n"], cands[b]["n"]):
                parent[find(a)] = find(b)
        elif c >= 0.5 * min(cands[a]["n"], cands[b]["n"]):
            parent[find(a)] = find(b)

    clusters: dict[str, list[str]] = defaultdict(list)
    for g in cands:
        clusters[find(g)].append(g)

    known = known_words or set()
    stories = []
    for members in clusters.values():
        # Words already tracked as themes (e.g. "usaid") can't name or carry a story on their own;
        # the story keeps its new phrases instead ("usaid files", "samantha power").
        fresh = [g for g in members if g not in known]
        if not fresh:
            continue
        top = max(fresh, key=lambda g: cands[g]["n"])
        bigrams = [g for g in fresh if " " in g and cands[g]["n"] >= 0.35 * cands[top]["n"]]
        label_g = max(bigrams, key=lambda g: cands[g]["n"]) if bigrams else top
        if " " not in label_g and len(in_bigrams.get(label_g, [])) >= 2:
            continue  # a bare shared name whose stories were split apart: ambiguous on its own
        label_set = set(gram_titles[label_g])
        keep = [label_g]
        for g in fresh:
            if g == label_g or cands[g]["n"] < 0.15 * cands[top]["n"]:
                continue
            if " " in g:
                keep.append(g)
                continue
            own = gram_titles[g]
            overlap = sum(1 for t in own if t in label_set) / max(1, len(own))
            surname = g == label_g.split()[-1] and all(b in members for b in in_bigrams.get(g, []))
            if overlap >= 0.75 or surname:
                keep.append(g)
        story_titles: set[int] = set()
        for g in keep:
            story_titles.update(gram_titles[g])
        forms = gram_form[label_g].most_common(1)
        label = forms[0][0] if forms else label_g.title()
        stories.append(
            {
                "label": label,
                # single words are matched only when capitalized (proper-noun use)
                "names": tuple(sorted({(gram_form[g].most_common(1)[0][0] if gram_form[g] else g.title()) for g in keep if " " not in g})),
                "phrases": tuple(sorted(g for g in keep if " " in g)),
                "titles": len(story_titles),
                "peak_week": weeks[cands[label_g]["peak_i"]],
                "burst": round(cands[label_g]["burst"], 2),
            }
        )
    # Keep every story from the last 3 weeks, then the biggest older ones.
    recent_weeks = set(weeks[-3:])
    stories.sort(key=lambda s: (s["peak_week"] not in recent_weeks, -s["titles"]))
    stories = stories[:max_stories]
    stories.sort(key=lambda s: (s["peak_week"], -s["titles"]), reverse=True)
    return stories
