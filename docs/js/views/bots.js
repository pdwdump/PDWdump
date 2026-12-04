// Bots, Copy-Paste Spammers, Shills & Sticky Snipers — with Status Filters, Activity Sparklines & Clickable Column Sorting

import { clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, privPill, tzPill, weekStripHtml } from "../api.js";

// Clean badge renderer for Bots & Shills: omits implied 'bot' pill and caps at 2 additional badges max
function botsAuthorHtml(a) {
  const pills = [];
  if (a.tier && a.tier !== "regular" && a.tier !== "bot") pills.push(a.tier);
  for (const t of a.tags || []) {
    if (t && t !== "bot" && !pills.includes(t) && pills.length < 2) pills.push(t);
  }
  const pillHtml = pills.slice(0, 2).map((t) => ` ${privPill(t)}`).join("");
  return `<span class="author-link" data-author="${esc(a.author)}">${esc(a.author)}</span>${pillHtml}`;
}

export function createBotsView(ctx, nav) {
  const state = {
    mode: "bots", // bots | repeaters | snipers | shills
    status: "all", // all | active | banned | inactive
    sortKey: "bot_score",
    sortDir: -1,
  };
  let container = null;
  function getSubtabs() {
    return [
      { key: "bots", label: "Bot Signals" },
      { key: "repeaters", label: "Copy-Paste Spammers" },
      { key: "snipers", label: "Sticky & /new Snipers" },
      { key: "shills", label: "Domain, @X & Topic Shills" },
    ];
  }
  function getActiveSubtab() { return state.mode; }
  function setSubtab(key) {
    state.mode = key;
    state.sortKey = key === "bots" ? "bot_score" : key === "repeaters" ? "dup_pct" : key === "snipers" ? "sticky_snipes" : "shill_score";
    state.sortDir = -1;
    if (container) render(container);
  }

  function render(el) {
    container = el;
    const pool = ctx.authorTable || [];
    const reasons = ctx.reasonsMap || {};
    const inRange = (a) => ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to);

    const rawSets = {
      bots: pool.filter((a) => a.bot_score >= 35 && inRange(a)),
      repeaters: pool.filter((a) => a.dup_pct >= 14 && inRange(a)),
      snipers: pool.filter((a) => (a.sticky_snipes >= 6 || (a.fast_cmts >= 15 && a.fast_rate >= 2.5)) && inRange(a)),
      shills: pool.filter((a) => a.shill_score >= 25 && inRange(a)),
    };

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Bots, Copy-Paste Repeaters, Snipers &amp; Shills</h1>
          <div class="view-sub">Click any column header to sort. Click any user to inspect their 24h clock, activity history &amp; repeated text.</div>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">High-Conviction Bots</div><div class="kpi-val" style="color:var(--cyan)">${rawSets.bots.length}</div><div class="kpi-note">0–1h sleep gap / automated feeders</div></div>
        <div class="kpi-tile"><div class="kpi-label">Copy-Paste Repeaters</div><div class="kpi-val">${rawSets.repeaters.length}</div><div class="kpi-note">≥14% duplicate comment bodies</div></div>
        <div class="kpi-tile"><div class="kpi-label">Sticky / /new Snipers</div><div class="kpi-val" style="color:var(--amber)">${rawSets.snipers.length}</div><div class="kpi-note">sub-60s / sub-120s comment campers</div></div>
        <div class="kpi-tile"><div class="kpi-label">Domain, @X &amp; Topic Shills</div><div class="kpi-val" style="color:var(--orange)">${rawSets.shills.length}</div><div class="kpi-note">pushing 1 domain, @X handle, or topic</div></div>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
          <div class="seg-bar" id="botModeBar">
            <button class="seg-btn ${state.mode === "bots" ? "active" : ""}" data-m="bots">Bot Signals (${rawSets.bots.length})</button>
            <button class="seg-btn ${state.mode === "repeaters" ? "active" : ""}" data-m="repeaters">Copy-Paste Spammers (${rawSets.repeaters.length})</button>
            <button class="seg-btn ${state.mode === "snipers" ? "active" : ""}" data-m="snipers">Sticky &amp; /new Snipers (${rawSets.snipers.length})</button>
            <button class="seg-btn ${state.mode === "shills" ? "active" : ""}" data-m="shills">Domain, @X &amp; Topic Shills (${rawSets.shills.length})</button>
          </div>
          <div class="seg-bar" id="botStatusBar"></div>
        </div>
        <div id="botStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div id="botBody"></div>
      </div>
    `;

    const draw = () => {
      const b = el.querySelector("#botBody");
      const statusEl = el.querySelector("#botStatus");
      const base = rawSets[state.mode] || [];
      const counts = {
        all: base.length,
        active: base.filter((a) => a.end_state === "active").length,
        banned: base.filter((a) => a.end_state === "banned").length,
        inactive: base.filter((a) => a.end_state === "silent" || a.end_state === "muzzled").length,
      };
      const stBar = el.querySelector("#botStatusBar");
      stBar.innerHTML = [
        ["all", `All (${fmtInt(counts.all)})`],
        ["active", `Active (${fmtInt(counts.active)})`],
        ["banned", `Banned (${fmtInt(counts.banned)})`],
        ["inactive", `Inactive (${fmtInt(counts.inactive)})`],
      ]
        .map(([k, lbl]) => `<button class="seg-btn ${k === state.status ? "active" : ""}" data-st="${k}">${lbl}</button>`)
        .join("");
      stBar.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.status = btn.dataset.st;
          draw();
        });
      });

      const list = base
        .filter((a) => {
          if (state.status === "all") return true;
          if (state.status === "active") return a.end_state === "active";
          if (state.status === "banned") return a.end_state === "banned";
          return a.end_state === "silent" || a.end_state === "muzzled";
        })
        .sort((a, c) => state.sortDir * ((a[state.sortKey] || 0) - (c[state.sortKey] || 0)));

      const th = (k, lbl) => {
        const act = state.sortKey === k;
        const arr = act ? (state.sortDir === -1 ? " ↓" : " ↑") : "";
        return `<th class="num sortable ${act ? "sorted" : ""}" data-bsort="${k}">${lbl}${arr}</th>`;
      };

      if (state.mode === "bots") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead><tr><th>User</th>${th("bot_score", "Bot Score")}<th>Status</th><th>Activity</th><th>24h Clock</th><th>Est. TZ</th>${th("entropy", "Entropy")}${th("sleep_gap", "Gap")}${th("posts", "Posts")}${th("comments", "Cmts")}${th("dup_pct", "Rep %")}<th>Mechanical Signature</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-bot">${a.bot_score}</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td class="num">${a.entropy}</td>
            <td class="num">${a.sleep_gap}h</td>
            <td class="num">${fmtInt(a.posts)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.dup_pct ? a.dup_pct + "%" : "—"}</td>
            <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[0] || "")}</td>
          </tr>`,
        });
      } else if (state.mode === "repeaters") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead><tr><th>User</th>${th("dup_pct", "Dup %")}<th>Status</th>${th("comments", "Cmts")}${th("cmts_per_day", "Cmts/Day")}${th("rem_rate", "Rem %")}<th>Activity</th><th>24h Clock</th><th>Est. TZ</th><th>Note</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-bot">${a.dup_pct}%</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.cmts_per_day}</td>
            <td class="num">${a.rem_rate}%</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[0] || "High comment prefix repetition")}</td>
          </tr>`,
        });
      } else if (state.mode === "snipers") {
        b.innerHTML = `
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:9px 12px;margin-bottom:10px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">What is Sticky &amp; /new Sniping?</b> Accounts that repeatedly land comments within <b>60 seconds</b> of a brand-new post going live (camping <code>/new</code> or running polling scripts) or within <b>120 seconds</b> of a thread getting stickied — often used to lock in the top-voted comment slot before organic readers arrive.
          </div>
          <div class="table-wrap"><table class="data">
          <thead><tr><th>User</th>${th("sticky_snipes", "Sticky Snipes")}${th("fast_cmts", "Sub-60s")}${th("fast_rate", "Sub-60s %")}${th("avg_cmt_score", "Avg Score")}${th("comments", "Total Cmts")}<th>Activity</th><th>24h Clock</th><th>Est. TZ</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-power">${fmtInt(a.sticky_snipes)}</span></td>
            <td class="num">${fmtInt(a.fast_cmts)}</td>
            <td class="num">${a.fast_rate}%</td>
            <td class="num">${a.avg_cmt_score}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
          </tr>`,
        });
      } else {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead><tr><th>User</th>${th("shill_score", "Shill Score")}<th>Status</th><th>Primary Target</th><th>Activity</th><th>24h Clock</th><th>Est. TZ</th>${th("posts", "Posts")}${th("comments", "Cmts")}${th("stickies", "Stickies")}<th>Evidence</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-shill">${a.shill_score}</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="mono">${esc(a.shill_target)}</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td class="num">${fmtInt(a.posts)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${fmtInt(a.stickies)}</td>
            <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[1] || "")}</td>
          </tr>`,
        });
      }

      b.querySelectorAll("th[data-bsort]").forEach((hdr) => {
        hdr.addEventListener("click", () => {
          const k = hdr.dataset.bsort;
          if (state.sortKey === k) state.sortDir *= -1;
          else {
            state.sortKey = k;
            state.sortDir = -1;
          }
          draw();
        });
      });
    };

    el.querySelectorAll("#botModeBar .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSubtab(btn.dataset.m);
        nav?.syncSubtabs?.();
      });
    });

    draw();
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
