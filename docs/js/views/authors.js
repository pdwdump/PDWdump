// Unified User Directory: True Network-Paginated All Users + Dedicated Small Role Shards
// Modpets (before Power Users) shares the exact same full columns as All Users.

import { agePill, authorHtml, clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, tzPill } from "../api.js";

const FILTERS = [
  { key: "all", label: "All Users", defaultSort: "volume" },
  { key: "mods", label: "Moderators (24)", defaultSort: "comments" },
  { key: "modpet", label: "Modpets", defaultSort: "stickies" },
  { key: "power", label: "Power Users", defaultSort: "comments" },
  { key: "bots_shills", label: "Bots & Shills", defaultSort: "bot_score" },
  { key: "trolls", label: "Trolls / Removals", defaultSort: "rem_score" },
  { key: "shadow", label: "Shadow", defaultSort: "composite" },
];

const SORTERS = {
  volume: (a, b) => b.posts + b.comments - (a.posts + a.comments) || b.stickies - a.stickies,
  composite: (a, b) =>
    Math.max(b.bot_score, b.burner_score, b.shill_score, b.rem_score, b.power_score, b.vote_score) -
      Math.max(a.bot_score, a.burner_score, a.shill_score, a.rem_score, a.power_score, a.vote_score) ||
    b.comments - a.comments,
  bot_score: (a, b) => b.bot_score - a.bot_score || b.shill_score - a.shill_score || b.entropy - a.entropy,
  rem_score: (a, b) => b.rem_score - a.rem_score || b.removed - a.removed,
  shill_score: (a, b) => b.shill_score - a.shill_score || b.posts - a.posts,
  burner_rank: (a, b) => b.burner_rank - a.burner_rank || b.last_day.localeCompare(a.last_day),
  vote_score: (a, b) => b.vote_score - a.vote_score || b.silent_boosts - a.silent_boosts,
  stickies: (a, b) => b.stickies - a.stickies || b.posts - a.posts,
  posts: (a, b) => b.posts - a.posts,
  comments: (a, b) => b.comments - a.comments,
  cmts_per_day: (a, b) => b.cmts_per_day - a.cmts_per_day || b.comments - a.comments,
};

function renderStandardRow(a) {
  return `<tr>
    <td>${authorHtml(a.author, a.tier, a)}</td>
    <td>${endStateBadge(a.end_state, a.gone_days)}</td>
    <td class="num">${a.bot_score >= 30 ? `<span class="sig-pill sig-bot">${a.bot_score}</span>` : `<span class="muted">${a.bot_score}</span>`}</td>
    <td class="num">${a.rem_score >= 40 ? `<span class="sig-pill sig-mod">${a.rem_score}</span>` : `<span class="muted">${a.rem_score}</span>`}</td>
    <td class="num">${a.shill_score >= 30 ? `<span class="sig-pill sig-shill" title="${esc(a.shill_target || "")}">${a.shill_score}</span>` : `<span class="muted">${a.shill_score}</span>`}</td>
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

const STANDARD_THEAD = `
  <thead>
    <tr>
      <th>User</th>
      <th>Status</th>
      <th class="num">Bot</th>
      <th class="num">Rem</th>
      <th class="num">Shill</th>
      <th>24h Clock</th>
      <th>Est. TZ</th>
      <th class="num">Posts</th>
      <th class="num">Stickies</th>
      <th class="num">Comments</th>
      <th class="num">Cmts/Day</th>
      <th class="num">Rem %</th>
      <th>Age</th>
    </tr>
  </thead>
`;

export function createAuthorsView(ctx, nav) {
  const state = {
    filter: "all",
    status: "all", // all | active | banned | inactive
    query: "",
    sortKey: "volume",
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
    if (fSpec) state.sortKey = fSpec.defaultSort;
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

  function renderShadowTable(wrap, list) {
    wrap.innerHTML = `
      <div class="muted" style="font-size:12px;margin-bottom:8px">
        Hyper-velocity young accounts, rigid work-shift operators, covert vote/sticky boost recipients, or campaign-pace accounts that went silent unbanned — all detected algorithmically.
      </div>
      <div id="shadowStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
      <div class="table-wrap"><table class="data">
        <thead>
          <tr><th>User</th><th>Status</th><th class="num">Posts</th><th class="num">Stickies</th><th class="num">Cmts</th><th class="num">Cmts/Day</th><th>24h Clock</th><th>Est. TZ</th><th>Age</th><th>Shadow Evidence</th></tr>
        </thead>
        <tbody id="shadowTbody"></tbody>
      </table></div>
      <div id="shadowSentinel" class="scroll-sentinel">Loading more…</div>
    `;
    mountInfiniteList({
      targetEl: wrap.querySelector("#shadowTbody"),
      sentinelEl: wrap.querySelector("#shadowSentinel"),
      statusEl: wrap.querySelector("#shadowStatus"),
      items: list,
      pageSize: 40,
      renderItem: (a) => `<tr>
        <td>${authorHtml(a.author, a.tier, a)}</td>
        <td>${endStateBadge(a.end_state, a.gone_days)}</td>
        <td class="num">${fmtInt(a.posts)}</td>
        <td class="num">${fmtInt(a.stickies)}</td>
        <td class="num">${fmtInt(a.comments)}</td>
        <td class="num">${a.cmts_per_day >= 25 ? `<span class="sig-pill sig-power">${a.cmts_per_day}</span>` : a.cmts_per_day}</td>
        <td>${clockStripHtml(a.hours_24)}</td>
        <td>${tzPill(a.tz)}</td>
        <td>${agePill(a.joined)}</td>
        <td class="muted" style="font-size:11.5px">${esc((a.shadow_reasons || []).join(" · "))}</td>
      </tr>`,
    });
  }

  function render(el) {
    container = el;
    const totalProfiled = ctx.authorIndex?.total || ctx.manifest.totals.authors_profiled;
    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">User Directory</h1>
          <div class="view-sub">${fmtInt(totalProfiled)} profiled users · paginated in 100-user chunks (~15 KB gz/page) for minimal bandwidth.</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input id="authorSearchInput" class="input" type="search" placeholder="Search username…" value="${esc(state.query)}" />
          <select id="authorSortSelect" class="input">
            <option value="volume" ${state.sortKey === "volume" ? "selected" : ""}>Sort: Total Activity ↓</option>
            <option value="comments" ${state.sortKey === "comments" ? "selected" : ""}>Sort: Most Comments ↓</option>
            <option value="cmts_per_day" ${state.sortKey === "cmts_per_day" ? "selected" : ""}>Sort: Cmts / Active Day ↓</option>
            <option value="posts" ${state.sortKey === "posts" ? "selected" : ""}>Sort: Most Posts ↓</option>
            <option value="stickies" ${state.sortKey === "stickies" ? "selected" : ""}>Sort: Most Stickies ↓</option>
            <option value="composite" ${state.sortKey === "composite" ? "selected" : ""}>Sort: Max Signal ↓</option>
            <option value="bot_score" ${state.sortKey === "bot_score" ? "selected" : ""}>Sort: Bot Score ↓</option>
            <option value="rem_score" ${state.sortKey === "rem_score" ? "selected" : ""}>Sort: Removals ↓</option>
            <option value="shill_score" ${state.sortKey === "shill_score" ? "selected" : ""}>Sort: Shill Score ↓</option>
            <option value="burner_rank" ${state.sortKey === "burner_rank" ? "selected" : ""}>Sort: Recent Burner ↓</option>
            <option value="vote_score" ${state.sortKey === "vote_score" ? "selected" : ""}>Sort: Vote Anomalies ↓</option>
          </select>
        </div>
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

      // Dedicated small role shards (modpet, power, bots_shills, trolls, shadow)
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
        const list = roleList.filter(matchesStatus).sort(SORTERS[state.sortKey] || SORTERS.volume);

        if (state.filter === "shadow") {
          renderShadowTable(wrap, list);
          return;
        }

        const modpetNote =
          state.filter === "modpet"
            ? `<div class="muted" style="font-size:12px;margin-bottom:8px">Strictly scoped to the ${list.length} unmistakable editorial VIPs (≥120 real stickies &amp; ≥3 simultaneous co-stickies, or ≥15 stickies at ≥30% sticky rate).</div>`
            : "";

        wrap.innerHTML = `
          ${modpetNote}
          <div id="authorStatusLine" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
          <div class="table-wrap"><table class="data">${STANDARD_THEAD}<tbody id="authorTbody"></tbody></table></div>
          <div id="authorSentinel" class="scroll-sentinel">Loading more users…</div>
        `;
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

      // ALL USERS: True network-paginated endless scrolling!
      const idx = ctx.authorIndex || { total: 0, page_size: 100, pages: 0, counts: { all: 0, active: 0, banned: 0, inactive: 0 }, names: [] };

      // If searching by username, search the lightweight names index first and fetch ONLY matching hash buckets!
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
        const profs = (await Promise.all(topMatches.map(([name]) => ctx.getAuthorProfile(name)))).filter(
          (a) => a && matchesSpan(a)
        );
        if (mySeq !== renderSeq) return;
        profs.sort(SORTERS[state.sortKey] || SORTERS.volume);
        wrap.innerHTML = `
          <div class="mono muted" style="font-size:11.5px;margin-bottom:8px">Showing ${profs.length} of ${fmtInt(statusFiltered.length)} matching users (fetched on demand)</div>
          <div class="table-wrap"><table class="data">${STANDARD_THEAD}<tbody>${profs.map(renderStandardRow).join("")}</tbody></table></div>
        `;
        return;
      }

      // Standard paginated All Users browsing (100 users fetched per scroll page!)
      drawStatusBar(idx.counts);
      wrap.innerHTML = `
        <div id="authorStatusLine" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div class="table-wrap"><table class="data">${STANDARD_THEAD}<tbody id="authorTbody"></tbody></table></div>
        <div id="authorSentinel" class="scroll-sentinel">Scroll to fetch next 100 users…</div>
      `;
      const tbody = wrap.querySelector("#authorTbody");
      const sentinel = wrap.querySelector("#authorSentinel");
      const statusLine = wrap.querySelector("#authorStatusLine");

      let nextPage = 0;
      let loadedRawCount = 0;
      let displayedCount = 0;
      let loading = false;
      const loadedAll = [];

      const updateStatus = () => {
        const sortNote = state.sortKey !== "volume" ? ` · sorted within loaded pages` : "";
        statusLine.textContent = `Showing ${fmtInt(displayedCount)} matching users (${fmtInt(loadedRawCount)} of ${fmtInt(idx.total)} fetched · page ${nextPage}/${idx.pages}${sortNote})`;
      };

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
          loadedAll.push(...matched);

          if (state.sortKey === "volume") {
            tbody.insertAdjacentHTML("beforeend", matched.map(renderStandardRow).join(""));
          } else {
            loadedAll.sort(SORTERS[state.sortKey] || SORTERS.volume);
            tbody.innerHTML = loadedAll.map(renderStandardRow).join("");
          }
          displayedCount = loadedAll.length;
          updateStatus();

          if (nextPage >= idx.pages) {
            sentinel.style.display = "none";
            cleanupNetObs();
          } else {
            sentinel.textContent = `Scroll or click to load next 100 users (page ${nextPage + 1}/${idx.pages})…`;
          }
          // If filter was strict and this page yielded < 15 rows, auto-fetch one more page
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
    el.querySelector("#authorSortSelect").addEventListener("change", (e) => {
      state.sortKey = e.target.value;
      renderRows();
    });
    el.querySelectorAll("#authorFilterBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const fSpec = FILTERS.find((f) => f.key === b.dataset.filter);
        state.filter = b.dataset.filter;
        if (fSpec) {
          state.sortKey = fSpec.defaultSort;
          el.querySelector("#authorSortSelect").value = state.sortKey;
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
