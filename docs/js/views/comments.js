// Comments Hub: DAILY Volume/Removals Chart + Column-Sortable Top Commenters, Status-Filterable Removals, & Illustrative Fast Vote-Bombs (Scatter + Sparklines)

import { authorHtml, clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, sparklineCurveSvg, tzPill, weekStripHtml } from "../api.js";
import { renderChart } from "../charts.js";

const TABS = [
  { key: "commenters", label: "Top Commenters" },
  { key: "removals", label: "Removals & Age Audit" },
  { key: "spikes", label: "Fast Vote-Bombs (≤75m)" },
];

export function createCommentsView(ctx, nav) {
  const state = {
    tab: "commenters", // commenters | removals | spikes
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
    const spanSpikes = (r.fast_comment_spikes || []).filter((sp) => ctx.inSpan(sp.day));

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Top &amp; Viral Comments</h1>
          <div class="view-sub">Daily comment &amp; removal trajectory, clickable-header Top Commenters, status-filterable Removals, and Fast Vote-Bombs (${ctx.span.from} → ${ctx.span.to}).</div>
        </div>
        <input id="cmtsHubSearch" class="input" type="search" placeholder="Filter text or user…" value="${esc(state.query)}" />
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Span Comments</div><div class="kpi-val">${fmtInt(spanCmts)}</div><div class="kpi-note">${days.length}d selected · ${fmtInt(Math.round(spanCmts / Math.max(1, days.length)))}/day</div></div>
        <div class="kpi-tile"><div class="kpi-label">Span Removals</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(spanRems)}</div><div class="kpi-note">${((100 * spanRems) / Math.max(1, spanCmts)).toFixed(2)}% of span comments</div></div>
        <div class="kpi-tile"><div class="kpi-label">Span Nukes</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(spanNukes)}</div><div class="kpi-note">thread/user wipe actions</div></div>
        <div class="kpi-tile"><div class="kpi-label">Fast Vote-Bombs (≤75m)</div><div class="kpi-val" style="color:var(--violet)">${fmtInt(spanSpikes.length)}</div><div class="kpi-note">single-cycle ≥+30 pt jumps</div></div>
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
        const sortShard = state.cmtSort === "cmts_per_day" ? "cmts_per_day" : "comments";
        if (!ctx.authorSorted[sortShard]) {
          b.innerHTML = `<div class="muted mono" style="padding:16px">Loading top commenters…</div>`;
          await ctx.ensureAuthorSorted(sortShard);
          if (state.tab !== "commenters") return;
        }
        const list = (ctx.authorSorted[sortShard] || [])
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
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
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
        if (!ctx.roleAuthors.trolls) {
          b.innerHTML = `<div class="muted mono" style="padding:16px">Loading removal profiles…</div>`;
          await ctx.ensureAuthorRole("trolls");
          if (state.tab !== "removals") return;
        }
        const maxRemSrc = Math.max(1, ...Object.values(r.removal_sources || {}));
        const baseTargets = (ctx.roleAuthors.trolls || [])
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
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="num" style="color:var(--rose)">${fmtInt(a.removed)}</td>
            <td class="num">${fmtInt(a.nuked)}</td>
            <td class="num">${fmtInt(a.filter_rem || 0)}</td>
            <td class="num">${a.rem_rate}%</td>
            <td class="num">${fmtInt(a.comments)}</td>
          </tr>`,
        });
      } else {
        const list = spanSpikes.filter(
          (sp) => !q || (sp.snippet || "").toLowerCase().includes(q) || (sp.author || "").toLowerCase().includes(q)
        );
        b.innerHTML = `
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">Fast Comment Vote-Bombs:</b> Comments jumping <b>≥+30 pts inside a single ≤75m crawl cycle</b>.
            A typical organic comment gains ~<b>3.5 pts/hr</b>; outliers below jump <b>10×–100× faster than normal</b> — especially suspect when occurring inside small threads (top-left of scatter plot).
          </div>
          <div class="chart-box-sm" style="margin-bottom:14px"><canvas id="spikeScatterChart"></canvas></div>
          <div id="spikesList"></div>
          <div id="spikesSentinel" class="scroll-sentinel">Loading more vote-bombs…</div>
        `;

        renderChart("spikeScatterChart", {
          type: "scatter",
          data: {
            datasets: [
              {
                label: "Fast Comment Vote-Bombs (Jump +pts vs Thread Size)",
                data: list.slice(0, 150).map((sp) => ({
                  x: sp.thread_comments || 0,
                  y: sp.delta_score,
                  author: sp.author,
                  dt: sp.dt_min,
                  mult: sp.vel_mult || Math.round(sp.vel_hr / 3.5),
                  after: sp.score_after,
                })),
                backgroundColor: "rgba(167, 139, 250, 0.72)",
                borderColor: "#c4b5fd",
                pointRadius: 4.5,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 180 },
            plugins: {
              legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } },
              tooltip: {
                callbacks: {
                  label: (c) => {
                    const d = c.raw;
                    return `${d.author}: +${d.y} pts in ${d.dt}m (${d.mult}× normal, ended at ${d.after} pts) in ${d.x}-cmt thread`;
                  },
                },
              },
            },
            scales: {
              x: { title: { display: true, text: "Total Comments in Thread", color: "#79879e", font: { size: 10 } }, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
              y: { title: { display: true, text: "Single-Cycle Vote Jump (+pts)", color: "#79879e", font: { size: 10 } }, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            },
          },
        });

        mountInfiniteList({
          targetEl: b.querySelector("#spikesList"),
          sentinelEl: b.querySelector("#spikesSentinel"),
          statusEl,
          items: list,
          pageSize: 30,
          emptyHtml: '<div class="muted" style="padding:14px">No matching vote-bombs in selected date range.</div>',
          renderItem: (sp) => {
            const mult = sp.vel_mult || (sp.vel_hr / 3.5).toFixed(1);
            const tStr = sp.t1_ms ? new Date(sp.t1_ms).toISOString().slice(11, 16) + " UTC" : "";
            return `<div class="evidence-item">
              <div class="spike-card-row">
                <div class="spike-card-main">
                  <div class="evidence-meta">
                    ${authorHtml(sp.author, sp.tier)}
                    <span class="sig-pill sig-vote">+${sp.delta_score} pts in ${sp.dt_min}m (${sp.vel_hr}/hr · ${mult}× normal)</span>
                    <span class="mono muted">${sp.score_before} → <b>${sp.score_after} pts</b> · ${sp.day} ${tStr} · ${fmtInt(sp.thread_comments || 0)}-cmt thread</span>
                    <span class="post-link muted" data-post-id="${sp.post_id}" data-post-uuid="${esc(sp.post_uuid || "")}" data-post-month="${sp.month}">on: ${esc(sp.post_title)}</span>
                  </div>
                  ${sp.snippet ? `<div class="evidence-text">${esc(sp.snippet)}</div>` : ""}
                </div>
                ${sparklineCurveSvg(sp.curve, sp.score_before, sp.score_after, sp.dt_min)}
              </div>
            </div>`;
          },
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
