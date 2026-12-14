// Comments Hub: daily volume/removals chart, most-upvoted comments, sortable top commenters & status-filterable removals

import { authorHtml, clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, tzPill, weekStripHtml } from "../api.js";
import { renderChart } from "../charts.js";
import { urlBind } from "./_ui.js";

const TABS = [
  { key: "top", label: "Most-Upvoted Comments" },
  { key: "controversial", label: "Ratioed / Dogpiled" },
  { key: "commenters", label: "Top Commenters" },
  { key: "removals", label: "Most-Removed Users" },
  { key: "edits", label: "Comment Edits" },
];

export function createCommentsView(ctx, nav) {
  const state = {
    tab: "top", // top | commenters | removals
    cmtSort: "comments",
    cmtDir: -1,
    remSort: "removed",
    remDir: -1,
    remStatus: "all", // all | active | banned | inactive
    query: "",
  };
  let container = null;

  function getSubtabs() { return TABS; }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) { state.tab = key; if (container) render(container); }

  function render(el) {
    container = el;
    const r = ctx.manifest.radar || {};
    const t = ctx.manifest.totals;
    const days = (ctx.manifest.calendar || []).filter((d) => ctx.inSpan(d.day));

    const spanCmts = days.reduce((s, d) => s + d.comments, 0);
    const spanRems = days.reduce((s, d) => s + d.removals, 0);
    const spanNukes = days.reduce((s, d) => s + d.nukes, 0);
    const spanTop = ((ctx.manifest.comments_hub || {}).top_comments || []).filter((c) => ctx.inSpan(c.day));

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Top Comments</h1>
          <div class="view-sub">Most-upvoted comments, the most prolific commenters, and the most-removed users (${ctx.span.from} → ${ctx.span.to}).</div>
        </div>
        <input id="cmtsHubSearch" class="input" type="search" placeholder="Filter text or user…" value="${esc(state.query)}" />
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Span Comments</div><div class="kpi-val">${fmtInt(spanCmts)}</div><div class="kpi-note">${days.length}d selected · ${fmtInt(Math.round(spanCmts / Math.max(1, days.length)))}/day</div></div>
        <div class="kpi-tile"><div class="kpi-label">Span Removals</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(spanRems)}</div><div class="kpi-note">${((100 * spanRems) / Math.max(1, spanCmts)).toFixed(2)}% of span comments</div></div>
        <div class="kpi-tile"><div class="kpi-label">Span Nukes</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(spanNukes)}</div><div class="kpi-note">thread/user wipe actions</div></div>
        <div class="kpi-tile"><div class="kpi-label">Top-Scoring Comment</div><div class="kpi-val" style="color:var(--amber)">${fmtInt(spanTop[0]?.score || 0)}</div><div class="kpi-note">${spanTop[0] ? esc(spanTop[0].author) + " · " + spanTop[0].day : "—"}</div></div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Daily Comment Volume, Removals &amp; Nukes</div>
            <div class="card-sub">Day-by-day comment volume alongside daily comment removals and nukes</div>
          </div>
        </div>
        <div class="chart-box-sm"><canvas id="cmtsHubChart"></canvas></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="cmtsHubTabBar">
            ${TABS.map(
              (tb) => `<button class="seg-btn ${tb.key === state.tab ? "active" : ""}" data-t="${tb.key}">${tb.label}</button>`
            ).join("")}
          </div>
          <div id="cmtsHubStatus" class="mono muted" style="font-size:11.5px"></div>
        </div>
        <div id="cmtsHubBody"></div>
      </div>
    `;

    // DAILY comment volume + removals + nukes chart
    renderChart("cmtsHubChart", {
      type: "bar",
      data: {
        labels: days.map((d) => d.day.slice(5)),
        datasets: [
          {
            label: "Daily Comments",
            data: days.map((d) => d.comments),
            backgroundColor: "rgba(34, 211, 238, 0.32)",
            borderColor: "#22d3ee",
            borderWidth: 1,
            yAxisID: "y",
          },
          {
            type: "line",
            label: "Daily Removals",
            data: days.map((d) => d.removals),
            borderColor: "#fb7185",
            tension: 0.2,
            pointRadius: days.length > 60 ? 0 : 2,
            borderWidth: 1.8,
            yAxisID: "y1",
          },
          {
            type: "line",
            label: "Daily Nukes",
            data: days.map((d) => d.nukes),
            borderColor: "#f43f5e",
            borderDash: [4, 3],
            tension: 0.2,
            pointRadius: 0,
            borderWidth: 1.5,
            yAxisID: "y1",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 180 },
        plugins: {
          legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 11 }, boxWidth: 10 } },
        },
        scales: {
          x: { grid: { color: "rgba(35,45,63,0.4)" }, ticks: { maxTicksLimit: 16, color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y1: { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, ticks: { color: "#fb7185", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        },
      },
    });

    const draw = async () => {
      const b = el.querySelector("#cmtsHubBody");
      const statusEl = el.querySelector("#cmtsHubStatus");
      const q = state.query.trim().toLowerCase();

      if (state.tab === "commenters") {
        if (!ctx._loaded.authorTable) {
          b.innerHTML = `<div class="muted mono" style="padding:16px">Loading top commenters…</div>`;
          await ctx.ensureAuthorTable();
          if (state.tab !== "commenters") return;
        }
        const list = ctx.authorTable
          .filter((a) => (!q || a.author.toLowerCase().includes(q)) && (ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to)))
          .sort((a, c) => state.cmtDir * ((a[state.cmtSort] || 0) - (c[state.cmtSort] || 0)));

        const th = (k, lbl) => {
          const act = state.cmtSort === k;
          const arr = act ? (state.cmtDir === -1 ? " ↓" : " ↑") : "";
          return `<th class="num sortable ${act ? "sorted" : ""}" data-cs="${k}">${lbl}${arr}</th>`;
        };

        b.innerHTML = `
          <div class="table-wrap"><table class="data">
            <thead>
              <tr>
                <th>User</th>
                <th>Status</th>
                ${th("comments", "Comments")}
                ${th("cmts_per_day", "Cmts/Day")}
                ${th("karma", "Total Karma")}
                ${th("avg_cmt_score", "Avg Score")}
                ${th("threads", "Threads")}
                <th>Activity</th>
                <th>24h Clock</th>
                <th>Est. TZ</th>
              </tr>
            </thead>
            <tbody id="topCmtTbody"></tbody>
          </table></div>
          <div id="topCmtSentinel" class="scroll-sentinel">Loading more commenters…</div>
        `;

        b.querySelectorAll("th[data-cs]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const k = btn.dataset.cs;
            if (state.cmtSort === k) state.cmtDir *= -1;
            else {
              state.cmtSort = k;
              state.cmtDir = -1;
            }
            draw();
          });
        });

        mountInfiniteList({
          targetEl: b.querySelector("#topCmtTbody"),
          sentinelEl: b.querySelector("#topCmtSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td>${endStateBadge(a.end_state, a.gone_days, a.gone_hours)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.cmts_per_day >= 25 ? `<span class="sig-pill sig-power">${a.cmts_per_day}</span>` : a.cmts_per_day}</td>
            <td class="num">${fmtInt(a.karma)}</td>
            <td class="num">${a.avg_cmt_score}</td>
            <td class="num">${fmtInt(a.threads)}</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
          </tr>`,
        });
      } else if (state.tab === "removals") {
        if (!ctx._loaded.authorTable) {
          b.innerHTML = `<div class="muted mono" style="padding:16px">Loading removal profiles…</div>`;
          await ctx.ensureAuthorTable();
          if (state.tab !== "removals") return;
        }
        const maxRemSrc = Math.max(1, ...Object.values(r.removal_sources || {}));
        const baseTargets = (ctx.authorTable || [])
          .filter((a) => a.removed >= 15 && (!q || a.author.toLowerCase().includes(q)) && (ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to)));

        const stCounts = {
          all: baseTargets.length,
          active: baseTargets.filter((a) => a.end_state === "active").length,
          banned: baseTargets.filter((a) => a.end_state === "banned").length,
          inactive: baseTargets.filter((a) => a.end_state === "silent" || a.end_state === "muzzled").length,
        };
        const remTargets = baseTargets
          .filter((a) => {
            if (state.remStatus === "all") return true;
            if (state.remStatus === "active") return a.end_state === "active";
            if (state.remStatus === "banned") return a.end_state === "banned";
            return a.end_state === "silent" || a.end_state === "muzzled";
          })
          .sort((a, c) => state.remDir * ((a[state.remSort] || 0) - (c[state.remSort] || 0)));

        const rth = (k, lbl) => {
          const act = state.remSort === k;
          const arr = act ? (state.remDir === -1 ? " ↓" : " ↑") : "";
          return `<th class="num sortable ${act ? "sorted" : ""}" data-rsort="${k}">${lbl}${arr}</th>`;
        };

        b.innerHTML = `
          <div class="grid-2" style="margin-bottom:16px">
            <div>
              <div class="kpi-label" style="margin-bottom:6px">Removal Sources (${fmtInt(t.removals)} total)</div>
              ${Object.entries(r.removal_sources || {})
                .map(
                  ([src, cnt]) => `<div class="meter-row">
                    <div class="meter-label">${esc(src)}</div>
                    <div class="meter-track"><div class="meter-fill" style="width:${(100 * cnt) / maxRemSrc}%;background:var(--rose)"></div></div>
                    <div class="meter-val">${fmtInt(cnt)}</div>
                  </div>`
                )
                .join("")}
            </div>
            <div>
              <div class="kpi-label" style="margin-bottom:6px">Removal Rate by Commenter Account Age</div>
              ${(r.removal_by_age || [])
                .map(
                  (c) => `<div class="meter-row">
                    <div class="meter-label">${c.cohort}</div>
                    <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, c.rate * 3.5)}%;background:var(--rose)"></div></div>
                    <div class="meter-val">${c.rate}% (${fmtInt(c.removed)})</div>
                  </div>`
                )
                .join("")}
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <div class="kpi-label">Most Frequently Removed Commenters</div>
            <div class="seg-bar" id="remStatusBar">
              ${[
                ["all", `All (${stCounts.all})`],
                ["active", `Active (${stCounts.active})`],
                ["banned", `Banned (${stCounts.banned})`],
                ["inactive", `Inactive (${stCounts.inactive})`],
              ]
                .map(([k, lbl]) => `<button class="seg-btn ${k === state.remStatus ? "active" : ""}" data-rs="${k}">${lbl}</button>`)
                .join("")}
            </div>
          </div>

          <div class="table-wrap"><table class="data">
            <thead><tr><th>User</th><th>Status</th>${rth("removed", "Removed")}${rth("nuked", "Nuked")}${rth("filter_rem", "Filtered")}${rth("rem_rate", "Rem %")}${rth("comments", "Total Cmts")}</tr></thead>
            <tbody id="remTbody"></tbody>
          </table></div>
          <div id="remSentinel" class="scroll-sentinel">Loading more…</div>
        `;

        b.querySelectorAll("#remStatusBar .seg-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            state.remStatus = btn.dataset.rs;
            draw();
          });
        });
        b.querySelectorAll("th[data-rsort]").forEach((hdr) => {
          hdr.addEventListener("click", () => {
            const k = hdr.dataset.rsort;
            if (state.remSort === k) state.remDir *= -1;
            else {
              state.remSort = k;
              state.remDir = -1;
            }
            draw();
          });
        });

        mountInfiniteList({
          targetEl: b.querySelector("#remTbody"),
          sentinelEl: b.querySelector("#remSentinel"),
          statusEl,
          items: remTargets,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td>${endStateBadge(a.end_state, a.gone_days, a.gone_hours)}</td>
            <td class="num" style="color:var(--rose)">${fmtInt(a.removed)}</td>
            <td class="num">${fmtInt(a.nuked)}</td>
            <td class="num">${fmtInt(a.filter_rem || 0)}</td>
            <td class="num">${a.rem_rate}%</td>
            <td class="num">${fmtInt(a.comments)}</td>
          </tr>`,
        });
      } else if (state.tab === "controversial") {
        const list = ((ctx.manifest.comments_hub || {}).controversial_comments || [])
          .filter((c) => ctx.inSpan(c.day) && (!q || (c.text || "").toLowerCase().includes(q) || (c.author || "").toLowerCase().includes(q)));
        b.innerHTML = `<div class="muted" style="font-size:12px;margin-bottom:10px">Comments stuck at <b>0–1 pt</b> (downvoted to the site floor) that provoked the heaviest direct reply storms.</div><div id="controvCmtList"></div><div id="controvCmtSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#controvCmtList"),
          sentinelEl: b.querySelector("#controvCmtSentinel"),
          statusEl,
          items: list,
          pageSize: 30,
          emptyHtml: '<div class="muted" style="padding:14px">No ratioed comments in this span.</div>',
          renderItem: (c) => `<div class="evidence-item">
              <div class="evidence-meta">
                <span class="sig-pill sig-mod">${fmtInt(c.replies)} replies · ${c.score} pt</span>
                ${authorHtml(c.author, c.tier)}
                <span class="mono muted">${c.day}</span>
                ${c.is_sticky_post ? '<span class="pill pill-modpet">sticky thread</span>' : ""}
                <span class="post-link muted" data-post-id="${c.post_id}" data-post-uuid="${esc(c.post_uuid || "")}" data-post-month="${c.month}">on: ${esc(c.post_title)}</span>
              </div>
              <div class="evidence-text">${esc(c.text)}</div>
            </div>`,
        });
      } else if (state.tab === "edits") {
        const es = (ctx.manifest.comments_hub || {}).edit_stats || {};
        const eds = (es.top_editors || []).filter((a) => !q || a.author.toLowerCase().includes(q));
        statusEl.textContent = `${fmtInt(eds.length)} heavy editors`;
        b.innerHTML = `
          <div class="grid-3" style="margin-bottom:14px">
            <div class="kpi-tile"><div class="kpi-label">Edited Comments</div><div class="kpi-val">${fmtInt(es.edited || 0)}</div><div class="kpi-note">${es.edit_rate_pct ?? 0}% of all comments</div></div>
            <div class="kpi-tile"><div class="kpi-label">Edited → Removed</div><div class="kpi-val" style="color:var(--rose)">${es.edited_rem_pct ?? 0}%</div><div class="kpi-note">${fmtInt(es.edited_removed || 0)} edited comments removed</div></div>
            <div class="kpi-tile"><div class="kpi-label">Unedited → Removed</div><div class="kpi-val">${es.unedited_rem_pct ?? 0}%</div><div class="kpi-note">baseline removal rate</div></div>
          </div>
          <div class="kpi-label" style="margin-bottom:6px">Accounts with highest edit rate (40+ comments, ≥5% edited)</div>
          <div class="table-wrap sticky-head"><table class="data">
            <thead><tr><th>User</th><th>Status</th><th class="num">Edit %</th><th class="num">Comments</th><th class="num">Rem %</th></tr></thead>
            <tbody>${eds.map((a) => `<tr>
              <td>${authorHtml(a.author, a.tier)}</td>
              <td>${endStateBadge(a.end_state, a.gone_days, a.gone_hours)}</td>
              <td class="num"><b style="color:var(--cyan)">${a.edit_pct}%</b></td>
              <td class="num">${fmtInt(a.comments)}</td>
              <td class="num">${a.rem_rate >= 10 ? `<span style="color:var(--rose)">${a.rem_rate}%</span>` : a.rem_rate + "%"}</td>
            </tr>`).join("") || '<tr><td colspan="5" class="muted">No edit data available yet.</td></tr>'}</tbody>
          </table></div>
        `;
      } else {
        const list = [...spanTop]
          .sort((a, b) => b.score - a.score)
          .filter((c) => !q || (c.text || "").toLowerCase().includes(q) || (c.author || "").toLowerCase().includes(q));
        b.innerHTML = `<div id="topCmtList"></div><div id="topCmtSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#topCmtList"),
          sentinelEl: b.querySelector("#topCmtSentinel"),
          statusEl,
          items: list,
          pageSize: 30,
          emptyHtml: '<div class="muted" style="padding:14px">No comments in the selected date range.</div>',
          renderItem: (c) => `<div class="evidence-item">
              <div class="evidence-meta">
                <span class="sig-pill sig-power">${fmtInt(c.score)} pts</span>
                ${authorHtml(c.author, c.tier)}
                <span class="mono muted">${c.day}</span>
                ${c.is_sticky_post ? '<span class="pill pill-modpet" title="Thread was observed stickied">sticky thread</span>' : ""}
                <span class="post-link muted" data-post-id="${c.post_id}" data-post-uuid="${esc(c.post_uuid || "")}" data-post-month="${c.month}">on: ${esc(c.post_title)}</span>
              </div>
              <div class="evidence-text">${esc(c.text)}</div>
            </div>`,
        });
      }
    };

    el.querySelectorAll("#cmtsHubTabBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.tab = b.dataset.t;
        el.querySelectorAll("#cmtsHubTabBar .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        nav?.syncSubtabs?.();
        draw();
      });
    });
    el.querySelector("#cmtsHubSearch").addEventListener("input", (e) => {
      state.query = e.target.value;
      draw();
    });

    draw();
  }

  const urlState = urlBind(state, { cmtSort: "s", cmtDir: "n", remSort: "s", remDir: "n", remStatus: "s", query: "s" });
  return { render, getUrlState: urlState.getUrlState, setUrlState: urlState.setUrlState, getSubtabs, getActiveSubtab, setSubtab };
}
