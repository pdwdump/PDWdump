// Unified User Directory: All Taxonomy Badges + Global Column-Header Sorting + Full-Timespan Activity Sparkline + True Paginated Endless Scroll

import { agePill, authorHtml, clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, tzPill, weekStripHtml } from "../api.js";

const FILTERS = [
  { key: "all", label: "All Users", defaultSort: "volume" },
  { key: "mods", label: "Moderators (24)", defaultSort: "comments" },
  { key: "modpet", label: "Modpets", defaultSort: "stickies" },
  { key: "manip", label: "Manipulators", defaultSort: "vote_score" },
  { key: "bots_shills", label: "Bots & Shills", defaultSort: "bot_score" },
  { key: "trolls", label: "Trolls / Removals", defaultSort: "rem_score" },
  { key: "shadow", label: "Shadow", defaultSort: "comments" },
  { key: "burners", label: "Burners", defaultSort: "burner_rank" },
  { key: "power", label: "Power Users", defaultSort: "comments" },
];

const SORTERS = {
  volume: (a, b) => b.posts + b.comments - (a.posts + a.comments) || b.stickies - a.stickies,
  bot_score: (a, b) => b.bot_score - a.bot_score || b.entropy - a.entropy || b.comments - a.comments,
  rem_score: (a, b) => b.rem_score - a.rem_score || b.removed - a.removed,
  shill_score: (a, b) => b.shill_score - a.shill_score || b.posts + b.comments - (a.posts + a.comments),
  vote_score: (a, b) => b.vote_score - a.vote_score || b.silent_boosts + b.flat_jumps - (a.silent_boosts + a.flat_jumps),
  burner_rank: (a, b) => b.burner_rank - a.burner_rank || b.burner_score - a.burner_score,
  stickies: (a, b) => b.stickies - a.stickies || b.posts - a.posts,
  posts: (a, b) => b.posts - a.posts,
  comments: (a, b) => b.comments - a.comments,
  cmts_per_day: (a, b) => b.cmts_per_day - a.cmts_per_day || b.comments - a.comments,
  rem_rate: (a, b) => b.rem_rate - a.rem_rate || b.removed - a.removed,
};

const GLOBAL_SORT_SHARDS = new Set([
  "bot_score", "rem_score", "shill_score", "posts", "stickies", "comments", "cmts_per_day", "rem_rate", "vote_score",
]);

export function createAuthorsView(ctx, nav) {
  const state = {
    filter: "all",
    status: "all", // all | active | banned | inactive
    query: "",
    sortKey: "volume",
    sortDir: -1, // -1 desc, +1 asc
    modSortKey: "comments",
    modSortDir: -1,
  };
  let container = null;
  let activeNetObs = null;
  let renderSeq = 0;

  function cleanupNetObs() {
    if (activeNetObs) {
      activeNetObs.disconnect();
      activeNetObs = null;
    }
  }

  function getSubtabs() {
    return FILTERS.map((f) => ({ key: f.key, label: f.label }));
  }
  function getActiveSubtab() { return state.filter; }
  function setSubtab(key) {
    const fSpec = FILTERS.find((f) => f.key === key);
    state.filter = key;
    if (fSpec) {
      state.sortKey = fSpec.defaultSort;
      state.sortDir = -1;
    }
    if (container) render(container);
  }

  function matchesStatus(a) {
    if (state.status === "all") return true;
    if (state.status === "active") return a.end_state === "active";
    if (state.status === "banned") return a.end_state === "banned";
    if (state.status === "inactive") return a.end_state === "silent" || a.end_state === "muzzled";
    return true;
  }

  function matchesSpan(a) {
    if (ctx.isFullSpan() || !a.first_day || !a.last_day) return true;
    return a.last_day >= ctx.span.from && a.first_day <= ctx.span.to;
  }

  function standardThead() {
    const th = (key, label, isNum = true) => {
      const active = state.sortKey === key;
      const arr = active ? (state.sortDir === -1 ? " ↓" : " ↑") : "";
      return `<th class="${isNum ? "num " : ""}sortable ${active ? "sorted" : ""}" data-sort="${key}" title="Click to sort by ${label}">${label}${arr}</th>`;
    };
    return `<thead><tr>
      <th>User</th>
      <th>Status</th>
      ${th("bot_score", "Bot")}
      ${th("rem_score", "Rem")}
      ${th("shill_score", "Shill")}
      <th>Activity</th>
      <th>24h Clock</th>
      <th>Est. TZ</th>
      ${th("posts", "Posts")}
      ${th("stickies", "Stickies")}
      ${th("comments", "Comments")}
      ${th("cmts_per_day", "Cmts/Day")}
      ${th("rem_rate", "Rem %")}
      <th>Age</th>
    </tr></thead>`;
  }

  function renderStandardRow(a) {
    return `<tr>
      <td>${authorHtml(a.author, a.tier, a)}</td>
      <td>${endStateBadge(a.end_state, a.gone_days)}</td>
      <td class="num">${a.bot_score >= 30 ? `<span class="sig-pill sig-bot">${a.bot_score}</span>` : `<span class="muted">${a.bot_score}</span>`}</td>
      <td class="num">${a.rem_score >= 40 ? `<span class="sig-pill sig-mod">${a.rem_score}</span>` : `<span class="muted">${a.rem_score}</span>`}</td>
      <td class="num">${a.shill_score >= 30 ? `<span class="sig-pill sig-shill" title="${esc(a.shill_target || "")}">${a.shill_score}</span>` : `<span class="muted">${a.shill_score}</span>`}</td>
      <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
      <td>${clockStripHtml(a.hours_24)}</td>
      <td>${tzPill(a.tz)}</td>
      <td class="num">${fmtInt(a.posts)}</td>
      <td class="num">${a.stickies ? `<span style="color:var(--amber)">${fmtInt(a.stickies)}</span>` : "0"}</td>
      <td class="num">${fmtInt(a.comments)}</td>
      <td class="num">${a.cmts_per_day >= 25 ? `<span class="sig-pill sig-power">${a.cmts_per_day}</span>` : a.cmts_per_day}</td>
      <td class="num">${a.rem_rate >= 10 ? `<span style="color:var(--rose)">${a.rem_rate}%</span>` : a.rem_rate + "%"}</td>
      <td>${agePill(a.joined)}</td>
    </tr>`;
  }

  function wireHeaderSort(wrap, onSort) {
    wrap.querySelectorAll("th[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.sort;
        if (state.sortKey === k) state.sortDir *= -1;
        else {
          state.sortKey = k;
          state.sortDir = -1;
        }
        onSort();
      });
    });
  }

  function sortArray(arr) {
    const cmp = SORTERS[state.sortKey] || SORTERS.volume;
    return [...arr].sort((a, b) => state.sortDir * -1 * cmp(a, b));
  }

  function renderModRosterTable(wrap) {
    const q = state.query.trim().toLowerCase();
    const modRoster = (ctx.manifest.moderators || []).filter(
      (m) => (!q || m.author.toLowerCase().includes(q)) && matchesStatus(m)
    );
    const sorted = [...modRoster].sort((a, b) => {
      const k = state.modSortKey;
      if (k === "author") return state.modSortDir * a.author.localeCompare(b.author);
      if (k === "last_day") return state.modSortDir * String(a.last_day || "").localeCompare(String(b.last_day || ""));
      return state.modSortDir * ((a[k] || 0) - (b[k] || 0));
    });
    const arrow = (k) => (state.modSortKey === k ? (state.modSortDir === -1 ? " ↓" : " ↑") : "");

    wrap.innerHTML = `
      <div class="muted" style="font-size:12px;margin-bottom:10px">
        Authoritative 24-moderator roster (click any column header to sort). Click any moderator to inspect their full activity log and top comments.
      </div>
      <div class="table-wrap"><table class="data">
        <thead>
          <tr>
            <th class="sortable" data-msort="author">Moderator${arrow("author")}</th>
            <th>Status</th>
            <th class="num sortable" data-msort="posts">Posts${arrow("posts")}</th>
            <th class="num sortable" data-msort="stickies">Stickies${arrow("stickies")}</th>
            <th class="num sortable" data-msort="comments">Comments${arrow("comments")}</th>
            <th class="num sortable" data-msort="mod_sticky_cmts">Sticky Cmts${arrow("mod_sticky_cmts")}</th>
            <th class="num sortable" data-msort="mod_first_cmts">1st Seeds${arrow("mod_first_cmts")}</th>
            <th>24h Clock</th>
            <th>Est. TZ</th>
            <th class="num sortable" data-msort="last_day">Last Seen${arrow("last_day")}</th>
            <th>Age</th>
          </tr>
        </thead>
        <tbody>
          ${sorted
            .map(
              (m) => `<tr>
                <td>${authorHtml(m.author, "mod")}</td>
                <td>${m.posts + m.comments > 0 ? endStateBadge(m.end_state, 0) : '<span class="pill pill-regular">no activity</span>'}</td>
                <td class="num">${fmtInt(m.posts)}</td>
                <td class="num">${m.stickies ? `<span style="color:var(--amber)">${fmtInt(m.stickies)}</span>` : "0"}</td>
                <td class="num">${fmtInt(m.comments)}</td>
                <td class="num">${fmtInt(m.mod_sticky_cmts)}</td>
                <td class="num">${m.mod_first_cmts ? `<span class="sig-pill sig-mod">${m.mod_first_cmts}</span>` : "0"}</td>
                <td>${m.posts + m.comments > 0 ? clockStripHtml(m.hours_24) : '<span class="muted">—</span>'}</td>
                <td>${tzPill(m.tz)}</td>
                <td class="num muted">${m.last_day || "—"}</td>
                <td>${agePill(m.joined)}</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table></div>
    `;

    wrap.querySelectorAll("th[data-msort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.msort;
        if (state.modSortKey === k) state.modSortDir *= -1;
        else {
          state.modSortKey = k;
          state.modSortDir = k === "author" ? 1 : -1;
        }
        renderModRosterTable(wrap);
      });
    });
  }

  function render(el) {
    container = el;
    const totalProfiled = ctx.authorIndex?.total || ctx.manifest.totals.authors_profiled;
    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">User Directory</h1>
          <div class="view-sub">${fmtInt(totalProfiled)} profiled users · click any column header to sort globally across all users · paginated in 100-user chunks.</div>
        </div>
        <input id="authorSearchInput" class="input" type="search" placeholder="Search username…" value="${esc(state.query)}" />
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
          <div class="seg-bar" id="authorFilterBar">
            ${FILTERS.map(
              (f) => `<button class="seg-btn ${f.key === state.filter ? "active" : ""}" data-filter="${f.key}">${f.label}</button>`
            ).join("")}
          </div>
          <div class="seg-bar" id="authorStatusBar"></div>
        </div>

        <div id="authorTableWrap"></div>
      </div>
    `;

    const drawStatusBar = (counts) => {
      const statusBar = el.querySelector("#authorStatusBar");
      statusBar.innerHTML = [
        ["all", `All (${fmtInt(counts.all)})`],
        ["active", `Active (${fmtInt(counts.active)})`],
        ["banned", `Banned (${fmtInt(counts.banned)})`],
        ["inactive", `Inactive (${fmtInt(counts.inactive)})`],
      ]
        .map(
          ([k, lbl]) => `<button class="seg-btn ${k === state.status ? "active" : ""}" data-status="${k}">${lbl}</button>`
        )
        .join("");

      statusBar.querySelectorAll(".seg-btn").forEach((sb) => {
        sb.addEventListener("click", () => {
          state.status = sb.dataset.status;
          renderRows();
        });
      });
    };

    const renderRows = async () => {
      const mySeq = ++renderSeq;
      cleanupNetObs();
      const wrap = el.querySelector("#authorTableWrap");
      const q = state.query.trim().toLowerCase();

      if (state.filter === "mods") {
        const mods = (ctx.manifest.moderators || []).filter((m) => !q || m.author.toLowerCase().includes(q));
        drawStatusBar({
          all: mods.length,
          active: mods.filter((m) => m.end_state === "active").length,
          banned: mods.filter((m) => m.end_state === "banned").length,
          inactive: mods.filter((m) => m.end_state === "silent" || m.end_state === "muzzled").length,
        });
        renderModRosterTable(wrap);
        return;
      }

      // Dedicated small role shards (modpet, manip, bots_shills, trolls, shadow, burners, power)
      if (state.filter !== "all") {
        if (!ctx.roleAuthors[state.filter]) {
          wrap.innerHTML = `<div class="muted mono" style="padding:16px">Loading ${esc(state.filter)} shard…</div>`;
          await ctx.ensureAuthorRole(state.filter);
          if (mySeq !== renderSeq) return;
        }
        const roleList = (ctx.roleAuthors[state.filter] || []).filter(
          (a) => (!q || a.author.toLowerCase().includes(q)) && matchesSpan(a)
        );
        drawStatusBar({
          all: roleList.length,
          active: roleList.filter((a) => a.end_state === "active").length,
          banned: roleList.filter((a) => a.end_state === "banned").length,
          inactive: roleList.filter((a) => a.end_state === "silent" || a.end_state === "muzzled").length,
        });
        const list = sortArray(roleList.filter(matchesStatus));

        wrap.innerHTML = `
          <div id="authorStatusLine" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
          <div class="table-wrap"><table class="data">${standardThead()}<tbody id="authorTbody"></tbody></table></div>
          <div id="authorSentinel" class="scroll-sentinel">Loading more users…</div>
        `;
        wireHeaderSort(wrap, renderRows);
        mountInfiniteList({
          targetEl: wrap.querySelector("#authorTbody"),
          sentinelEl: wrap.querySelector("#authorSentinel"),
          statusEl: wrap.querySelector("#authorStatusLine"),
          items: list,
          pageSize: 40,
          renderItem: renderStandardRow,
        });
        return;
      }

      // ALL USERS
      const idx = ctx.authorIndex || { total: 0, page_size: 100, pages: 0, counts: { all: 0, active: 0, banned: 0, inactive: 0 }, names: [] };

      // 1) Username search: search lightweight index first & fetch only matching hash buckets
      if (q) {
        const matchedEntries = idx.names.filter(([name]) => name.toLowerCase().includes(q));
        drawStatusBar({
          all: matchedEntries.length,
          active: matchedEntries.filter(([, , st]) => st === "active").length,
          banned: matchedEntries.filter(([, , st]) => st === "banned").length,
          inactive: matchedEntries.filter(([, , st]) => st === "silent" || st === "muzzled").length,
        });
        const statusFiltered = matchedEntries.filter(([, , st]) => {
          if (state.status === "all") return true;
          if (state.status === "active") return st === "active";
          if (state.status === "banned") return st === "banned";
          return st === "silent" || st === "muzzled";
        });
        const topMatches = statusFiltered.slice(0, 40);
        wrap.innerHTML = `<div class="muted mono" style="padding:14px">Fetching ${topMatches.length} matching user profiles…</div>`;
        const profs = sortArray(
          (await Promise.all(topMatches.map(([name]) => ctx.getAuthorProfile(name)))).filter((a) => a && matchesSpan(a))
        );
        if (mySeq !== renderSeq) return;
        wrap.innerHTML = `
          <div class="mono muted" style="font-size:11.5px;margin-bottom:8px">Showing ${profs.length} of ${fmtInt(statusFiltered.length)} matching users</div>
          <div class="table-wrap"><table class="data">${standardThead()}<tbody>${profs.map(renderStandardRow).join("")}</tbody></table></div>
        `;
        wireHeaderSort(wrap, renderRows);
        return;
      }

      // 2) Global column-header sort (Bot, Rem, Shill, Posts, Stickies, Comments, Cmts/Day, Rem %):
      // Fetch the true global top-150 shard across ALL 6,396 users!
      if (state.sortKey !== "volume" && GLOBAL_SORT_SHARDS.has(state.sortKey)) {
        drawStatusBar(idx.counts);
        if (!ctx.authorSorted[state.sortKey]) {
          wrap.innerHTML = `<div class="muted mono" style="padding:16px">Loading global top users sorted by ${esc(state.sortKey)}…</div>`;
          await ctx.ensureAuthorSorted(state.sortKey);
          if (mySeq !== renderSeq) return;
        }
        const list = sortArray(
          (ctx.authorSorted[state.sortKey] || []).filter((a) => matchesStatus(a) && matchesSpan(a))
        );
        wrap.innerHTML = `
          <div id="authorStatusLine" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
          <div class="table-wrap"><table class="data">${standardThead()}<tbody id="authorTbody"></tbody></table></div>
          <div id="authorSentinel" class="scroll-sentinel">Loading more…</div>
        `;
        wireHeaderSort(wrap, renderRows);
        mountInfiniteList({
          targetEl: wrap.querySelector("#authorTbody"),
          sentinelEl: wrap.querySelector("#authorSentinel"),
          statusEl: wrap.querySelector("#authorStatusLine"),
          items: list,
          pageSize: 40,
          renderItem: renderStandardRow,
        });
        return;
      }

      // 3) Default paginated All Users browsing by Total Activity (100 users fetched per scroll page!)
      drawStatusBar(idx.counts);
      wrap.innerHTML = `
        <div id="authorStatusLine" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div class="table-wrap"><table class="data">${standardThead()}<tbody id="authorTbody"></tbody></table></div>
        <div id="authorSentinel" class="scroll-sentinel">Scroll to fetch next 100 users…</div>
      `;
      wireHeaderSort(wrap, renderRows);
      const tbody = wrap.querySelector("#authorTbody");
      const sentinel = wrap.querySelector("#authorSentinel");
      const statusLine = wrap.querySelector("#authorStatusLine");

      let nextPage = 0;
      let loadedRawCount = 0;
      let displayedCount = 0;
      let loading = false;

      const fetchNextPage = async () => {
        if (loading || nextPage >= idx.pages) {
          if (nextPage >= idx.pages) sentinel.style.display = "none";
          return;
        }
        loading = true;
        sentinel.textContent = `Fetching page ${nextPage + 1} of ${idx.pages}…`;
        try {
          const pageItems = await ctx.ensureAuthorPage(nextPage);
          if (mySeq !== renderSeq) return;
          nextPage += 1;
          loadedRawCount += pageItems.length;
          const matched = pageItems.filter((a) => matchesStatus(a) && matchesSpan(a));
          tbody.insertAdjacentHTML("beforeend", matched.map(renderStandardRow).join(""));
          displayedCount += matched.length;
          statusLine.textContent = `Showing ${fmtInt(displayedCount)} matching users (${fmtInt(loadedRawCount)} of ${fmtInt(idx.total)} fetched · page ${nextPage}/${idx.pages})`;

          if (nextPage >= idx.pages) {
            sentinel.style.display = "none";
            cleanupNetObs();
          } else {
            sentinel.textContent = `Scroll or click to load next 100 users (page ${nextPage + 1}/${idx.pages})…`;
          }
          if (displayedCount < 15 && nextPage < idx.pages) {
            loading = false;
            await fetchNextPage();
            return;
          }
        } finally {
          loading = false;
        }
      };

      sentinel.onclick = () => fetchNextPage();
      await fetchNextPage();
      if (mySeq !== renderSeq) return;

      if (nextPage < idx.pages && typeof IntersectionObserver !== "undefined") {
        activeNetObs = new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) fetchNextPage();
          },
          { rootMargin: "260px 0px" }
        );
        activeNetObs.observe(sentinel);
      }
    };

    el.querySelector("#authorSearchInput").addEventListener("input", (e) => {
      state.query = e.target.value;
      renderRows();
    });
    el.querySelectorAll("#authorFilterBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const fSpec = FILTERS.find((f) => f.key === b.dataset.filter);
        state.filter = b.dataset.filter;
        if (fSpec) {
          state.sortKey = fSpec.defaultSort;
          state.sortDir = -1;
        }
        el.querySelectorAll("#authorFilterBar .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        nav?.syncSubtabs?.();
        renderRows();
      });
    });

    renderRows();
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
