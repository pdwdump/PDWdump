// User Directory: all profiled users decoded from the binary table.bin, with taxonomy/status filters and sortable columns.

import { agePill, authorHtml, clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, tzPill, weekStripHtml } from "../api.js";
import { urlBind } from "./_ui.js";

const FILTERS = [
  { key: "all", label: "All Users", defaultSort: "volume" },
  { key: "power", label: "Power Users", defaultSort: "comments" },
  { key: "mods", label: "Moderators (24)", defaultSort: "comments" },
  { key: "modpet", label: "Modpets", defaultSort: "stickies" },
  { key: "bots_shills", label: "Bots & Shills", defaultSort: "bot_score" },
  { key: "burner", label: "Burners", defaultSort: "burner_rank" },
  { key: "trolls", label: "Trolls", defaultSort: "rem_score" },
  { key: "campaign", label: "Raid Accounts", defaultSort: "rem_rate" },
  { key: "chain", label: "Evasion Chains", defaultSort: "rem_rate" },
];

const SORTERS = {
  volume: (a, b) => b.posts + b.comments - (a.posts + a.comments) || b.stickies - a.stickies,
  bot_score: (a, b) => b.bot_score - a.bot_score || b.comments - a.comments,
  rem_score: (a, b) => b.rem_score - a.rem_score || b.rem_rate - a.rem_rate || b.comments - a.comments,
  shill_score: (a, b) => b.shill_score - a.shill_score || b.posts + b.comments - (a.posts + a.comments),
  burner_rank: (a, b) => b.burner_rank - a.burner_rank || b.burner_score - a.burner_score,
  stickies: (a, b) => b.stickies - a.stickies || b.posts - a.posts,
  posts: (a, b) => b.posts - a.posts,
  comments: (a, b) => b.comments - a.comments,
  cmts_per_day: (a, b) => b.cmts_per_day - a.cmts_per_day || b.comments - a.comments,
  rem_rate: (a, b) => (b.comments >= 25 ? b.rem_rate : -1) - (a.comments >= 25 ? a.rem_rate : -1) || b.rem_score - a.rem_score,
};

function hasTag(a, tag) {
  return a.tier === tag || (Array.isArray(a.tags) && a.tags.includes(tag));
}

export function createAuthorsView(ctx, nav) {
  const state = {
    filter: "all",
    status: "all", // all | active | banned | inactive
    query: "",
    sortKey: "volume",
    sortDir: -1,
    modSortKey: "comments",
    modSortDir: -1,
  };
  let container = null;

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

  function matchesRoleKey(a, f) {
    if (f === "all") return true;
    if (f === "mods") return a.tier === "mod" || a.tier === "admin";
    if (f === "modpet") return hasTag(a, "modpet");
    if (f === "bots_shills") return hasTag(a, "bot") || hasTag(a, "shill") || a.bot_score >= 35 || a.shill_score >= 25;
    if (f === "trolls") return hasTag(a, "troll") || a.rem_score >= 45;
    if (f === "campaign") return hasTag(a, "campaign");
    if (f === "chain") return hasTag(a, "chain");
    if (f === "burner") return hasTag(a, "burner") || a.burner_score >= 40;
    if (f === "power") return a.tier === "power";
    return true;
  }

  function matchesRole(a) {
    return matchesRoleKey(a, state.filter);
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
      <div class="table-wrap sticky-head"><table class="data">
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
                <td>${m.posts + m.comments > 0 ? endStateBadge(m.end_state, m.gone_days || 0) : '<span class="pill pill-regular">no activity</span>'}</td>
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
    const allUsers = ctx.authorTable || [];
    const totalSeen = ctx.manifest.totals.unique_authors || allUsers.length;
    const baseSpanUsers = allUsers.filter((a) => matchesSpan(a));
    const roleCounts = {};
    for (const f of FILTERS) {
      roleCounts[f.key] = f.key === "mods"
        ? (ctx.manifest.moderators || []).length
        : baseSpanUsers.filter((a) => matchesRoleKey(a, f.key)).length;
    }

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">User Directory</h1>
          <div class="view-sub">${fmtInt(allUsers.length)} profiled users (≥5 comments or ≥2 posts) out of ${fmtInt(totalSeen)} total unique users seen · click any column header to sort.</div>
        </div>
        <input id="authorSearchInput" class="input" type="search" placeholder="Search username…" value="${esc(state.query)}" />
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
          <div class="seg-bar" id="authorFilterBar">
            ${FILTERS.map(
              (f) => `<button class="seg-btn ${f.key === state.filter ? "active" : ""}" data-filter="${f.key}">${f.label.replace(/\s*\(\d+\)$/, "")} (${fmtInt(roleCounts[f.key] || 0)})</button>`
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

    const renderRows = () => {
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

      const roleMatched = allUsers.filter(
        (a) => (!q || a.author.toLowerCase().includes(q)) && matchesSpan(a) && matchesRole(a)
      );
      drawStatusBar({
        all: roleMatched.length,
        active: roleMatched.filter((a) => a.end_state === "active").length,
        banned: roleMatched.filter((a) => a.end_state === "banned").length,
        inactive: roleMatched.filter((a) => a.end_state === "silent" || a.end_state === "muzzled").length,
      });

      const cmp = SORTERS[state.sortKey] || SORTERS.volume;
      const list = roleMatched.filter(matchesStatus).sort((a, b) => state.sortDir * -1 * cmp(a, b));

      wrap.innerHTML = `
        <div id="authorStatusLine" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div class="table-wrap sticky-head"><table class="data">${standardThead()}<tbody id="authorTbody"></tbody></table></div>
        <div id="authorSentinel" class="scroll-sentinel">Loading more users…</div>
      `;

      wrap.querySelectorAll("th[data-sort]").forEach((th) => {
        th.addEventListener("click", () => {
          const k = th.dataset.sort;
          if (state.sortKey === k) state.sortDir *= -1;
          else {
            state.sortKey = k;
            state.sortDir = -1;
          }
          renderRows();
        });
      });

      mountInfiniteList({
        targetEl: wrap.querySelector("#authorTbody"),
        sentinelEl: wrap.querySelector("#authorSentinel"),
        statusEl: wrap.querySelector("#authorStatusLine"),
        items: list,
        pageSize: 40,
        emptyHtml: `<tr><td colspan="14" class="muted" style="text-align:center;padding:18px">No users match the current filter combination.</td></tr>`,
        renderItem: renderStandardRow,
      });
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

  const urlState = urlBind(state, { status: "s", query: "s", sortKey: "s", sortDir: "n", modSortKey: "s", modSortDir: "n" });
  return { render, getUrlState: urlState.getUrlState, setUrlState: urlState.setUrlState, getSubtabs, getActiveSubtab, setSubtab };
}
