// Comments Hub: Visual Top KPIs + Weekly Comment Volume/Removals Chart + Date-Filterable Endless-Scroll Tabs

import { authorHtml, clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, tzPill } from "../api.js";
import { renderChart } from "../charts.js";

const TABS = [
  { key: "top", label: "Most Upvoted" },
  { key: "spikes", label: "Fast Vote-Bombs (≤75m)" },
  { key: "commenters", label: "Top Commenters" },
  { key: "removals", label: "Removals & Age Audit" },
];

export function createCommentsView(ctx, nav) {
  const state = {
    tab: "top",
    query: "",
  };
  let container = null;

  function getSubtabs() { return TABS; }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) { state.tab = key; if (container) render(container); }

  function render(el) {
    container = el;
    const hub = ctx.manifest.comments_hub || { top_comments: [] };
    const r = ctx.manifest.radar || {};
    const t = ctx.manifest.totals;
    const days = (ctx.manifest.calendar || []).filter((d) => ctx.inSpan(d.day));
    const weeks = (ctx.manifest.vitality_weekly || []).filter((w) => w.days_covered >= 6 && ctx.weekInSpan(w.start_day));

    const spanCmts = days.reduce((s, d) => s + d.comments, 0);
    const spanRems = days.reduce((s, d) => s + d.removals, 0);
    const spanNukes = days.reduce((s, d) => s + d.nukes, 0);
    const spanTop = (hub.top_comments || []).filter((c) => ctx.inSpan(c.day));
    const topCmt = spanTop[0];

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Top &amp; Viral Comments</h1>
          <div class="view-sub">Scrollable, date-filterable comments (${ctx.span.from} → ${ctx.span.to}), fast vote-bombs, top commenters, and removal patterns.</div>
        </div>
        <input id="cmtsHubSearch" class="input" type="search" placeholder="Filter text or user…" value="${esc(state.query)}" />
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Span Comments</div><div class="kpi-val">${fmtInt(spanCmts)}</div><div class="kpi-note">${days.length}d selected</div></div>
        <div class="kpi-tile"><div class="kpi-label">Top Comment Score</div><div class="kpi-val" style="color:var(--emerald)">+${topCmt ? fmtInt(topCmt.score) : "—"}</div><div class="kpi-note">${topCmt ? esc(topCmt.author) : ""}</div></div>
        <div class="kpi-tile"><div class="kpi-label">Fast Vote-Bombs (≤75m)</div><div class="kpi-val" style="color:var(--violet)">${fmtInt(t.vote_spikes)}</div><div class="kpi-note">single-cycle ≥+30 pt jumps</div></div>
        <div class="kpi-tile"><div class="kpi-label">Span Removals / Nukes</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(spanRems)}</div><div class="kpi-note">${fmtInt(spanNukes)} nuked (${((100 * spanRems) / Math.max(1, spanCmts)).toFixed(2)}%)</div></div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Weekly Comment Volume &amp; Removals</div>
            <div class="card-sub">Full-week comment totals alongside weekly removal &amp; nuke counts</div>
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

    renderChart("cmtsHubChart", {
      type: "bar",
      data: {
        labels: weeks.map((w) => w.start_day.slice(5)),
        datasets: [
          {
            label: "Weekly Comments",
            data: weeks.map((w) => w.comments),
            backgroundColor: "rgba(34, 211, 238, 0.34)",
            borderColor: "#22d3ee",
            borderWidth: 1,
            borderRadius: 2,
            yAxisID: "y",
          },
          {
            type: "line",
            label: "Weekly Removals",
            data: weeks.map((w) => w.removals),
            borderColor: "#fb7185",
            tension: 0.25,
            pointRadius: 2,
            yAxisID: "y1",
          },
          {
            type: "line",
            label: "Weekly Nukes",
            data: weeks.map((w) => w.nukes),
            borderColor: "#f43f5e",
            borderDash: [4, 3],
            tension: 0.25,
            pointRadius: 1.5,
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
          x: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y1: { position: "right", grid: { drawOnChartArea: false }, ticks: { color: "#fb7185", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        },
      },
    });

    const draw = async () => {
      const b = el.querySelector("#cmtsHubBody");
      const statusEl = el.querySelector("#cmtsHubStatus");
      const q = state.query.trim().toLowerCase();

      if (state.tab === "top") {
        const list = spanTop.filter(
          (c) => !q || (c.text || "").toLowerCase().includes(q) || (c.author || "").toLowerCase().includes(q) || (c.post_title || "").toLowerCase().includes(q)
        );
        b.innerHTML = `<div id="cmtsList"></div><div id="cmtsSentinel" class="scroll-sentinel">Loading more comments…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#cmtsList"),
          sentinelEl: b.querySelector("#cmtsSentinel"),
          statusEl,
          items: list,
          pageSize: 35,
          emptyHtml: '<div class="muted" style="padding:14px">No matching comments in selected date range.</div>',
          renderItem: (c) => `<div class="evidence-item">
            <div class="evidence-meta">
              <span class="sig-pill sig-ok">+${fmtInt(c.score)} pts</span>
              ${authorHtml(c.author, c.tier)}
              ${c.is_sticky_post ? '<span class="sig-pill sig-power">sticky thread</span>' : ""}
              <span class="mono muted">${c.day}</span>
              <span class="post-link muted" data-post-id="${c.post_id}" data-post-uuid="${esc(c.post_uuid || "")}" data-post-month="${c.month}">on: ${esc(c.post_title || "#" + c.post_id)}</span>
            </div>
            <div class="evidence-text">${esc(c.text)}</div>
          </div>`,
        });
      } else if (state.tab === "spikes") {
        const list = (r.fast_comment_spikes || []).filter(
          (sp) => ctx.inSpan(sp.day) && (!q || (sp.snippet || "").toLowerCase().includes(q) || (sp.author || "").toLowerCase().includes(q))
        );
        b.innerHTML = `<div id="spikesList"></div><div id="spikesSentinel" class="scroll-sentinel">Loading more vote-bombs…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#spikesList"),
          sentinelEl: b.querySelector("#spikesSentinel"),
          statusEl,
          items: list,
          pageSize: 35,
          emptyHtml: '<div class="muted" style="padding:14px">No matching vote-bombs in selected date range.</div>',
          renderItem: (sp) => `<div class="evidence-item">
            <div class="evidence-meta">
              ${authorHtml(sp.author, sp.tier)}
              <span class="sig-pill sig-vote">+${sp.delta_score} pts in ${sp.dt_min}m (${sp.vel_hr}/hr)</span>
              <span class="mono muted">${sp.score_before} → ${sp.score_after} · ${sp.day}</span>
              <span class="post-link muted" data-post-id="${sp.post_id}" data-post-uuid="${esc(sp.post_uuid || "")}" data-post-month="${sp.month}">on: ${esc(sp.post_title)}</span>
            </div>
            ${sp.snippet ? `<div class="evidence-text">${esc(sp.snippet)}</div>` : ""}
          </div>`,
        });
      } else if (state.tab === "commenters") {
        if (!ctx.authorPages.has(0)) {
          b.innerHTML = `<div class="muted mono" style="padding:16px">Loading top commenters…</div>`;
          await ctx.ensureAuthorPage(0);
          if (state.tab !== "commenters") return;
        }
        const list = (ctx.authorPages.get(0) || [])
          .filter((a) => (!q || a.author.toLowerCase().includes(q)) && (ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to)))
          .sort((a, b) => b.comments - a.comments);
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead><tr><th>User</th><th>Status</th><th class="num">Comments ↓</th><th class="num">Cmts/Day</th><th class="num">Total Karma</th><th class="num">Avg Score</th><th class="num">Threads</th><th>24h Clock</th><th>Est. TZ</th></tr></thead>
          <tbody id="topCmtTbody"></tbody>
        </table></div><div id="topCmtSentinel" class="scroll-sentinel">Loading more commenters…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#topCmtTbody"),
          sentinelEl: b.querySelector("#topCmtSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.cmts_per_day}</td>
            <td class="num">${fmtInt(a.karma)}</td>
            <td class="num">${a.avg_cmt_score}</td>
            <td class="num">${fmtInt(a.threads)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
          </tr>`,
        });
      } else {
        if (!ctx.roleAuthors.trolls) {
          b.innerHTML = `<div class="muted mono" style="padding:16px">Loading removal profiles…</div>`;
          await ctx.ensureAuthorRole("trolls");
          if (state.tab !== "removals") return;
        }
        const maxRemSrc = Math.max(1, ...Object.values(r.removal_sources || {}));
        const remTargets = (ctx.roleAuthors.trolls || [])
          .filter((a) => a.removed >= 15 && (!q || a.author.toLowerCase().includes(q)) && (ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to)))
          .sort((a, b) => b.removed - a.removed);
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

          <div class="kpi-label" style="margin-bottom:6px">Most Frequently Removed Commenters</div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>User</th><th>Status</th><th class="num">Removed ↓</th><th class="num">Nuked</th><th class="num">Filtered</th><th class="num">Rem %</th><th class="num">Total Cmts</th></tr></thead>
            <tbody id="remTbody"></tbody>
          </table></div>
          <div id="remSentinel" class="scroll-sentinel">Loading more…</div>
        `;
        mountInfiniteList({
          targetEl: b.querySelector("#remTbody"),
          sentinelEl: b.querySelector("#remSentinel"),
          statusEl,
          items: remTargets,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="num" style="color:var(--rose)">${fmtInt(a.removed)}</td>
            <td class="num">${fmtInt(a.nuked)}</td>
            <td class="num">${fmtInt(a.filter_rem || 0)}</td>
            <td class="num">${a.rem_rate}%</td>
            <td class="num">${fmtInt(a.comments)}</td>
          </tr>`,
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

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
