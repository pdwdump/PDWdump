// Posts Hub: Visual Top KPIs + Weekly Sticky/Regular Score & Removals/Nukes/Bans Charts + Date-Filterable Endless-Scroll Post Tabs

import { authorHtml, esc, fmtDurMin, fmtInt, mountInfiniteList } from "../api.js";
import { renderChart } from "../charts.js";

const TABS = [
  { key: "top_score", label: "Top by Score" },
  { key: "top_comments", label: "Most Discussed" },
  { key: "instant_stickies", label: "Instant Stickies (<10m)" },
  { key: "failed_stickies", label: "Failed Stickies" },
  { key: "longest_stickies", label: "Longest-Pinned" },
];

export function createPostsView(ctx, nav) {
  const state = {
    tab: "top_score",
    query: "",
  };
  let container = null;

  function getSubtabs() { return TABS; }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) { state.tab = key; if (container) render(container); }

  function render(el) {
    container = el;
    const hub = ctx.manifest.posts_hub || {};
    const days = (ctx.manifest.calendar || []).filter((d) => ctx.inSpan(d.day));
    const weeks = (ctx.manifest.vitality_weekly || []).filter((w) => w.days_covered >= 6 && ctx.weekInSpan(w.start_day));

    const spanPosts = days.reduce((s, d) => s + d.posts, 0);
    const spanStickies = days.reduce((s, d) => s + d.stickies, 0);
    const spanRems = days.reduce((s, d) => s + d.removals, 0);
    const spanNukes = days.reduce((s, d) => s + d.nukes, 0);
    const spanBanned = weeks.reduce((s, w) => s + (w.departed_banned || 0), 0);

    const filterTabList = (key) =>
      (hub[key] || []).filter((p) => {
        if (!ctx.inSpan(p.day)) return false;
        const q = state.query.trim().toLowerCase();
        if (!q) return true;
        return (
          (p.title || "").toLowerCase().includes(q) ||
          (p.author || "").toLowerCase().includes(q) ||
          (p.domain || "").toLowerCase().includes(q)
        );
      });

    const tabCounts = {};
    for (const tb of TABS) tabCounts[tb.key] = filterTabList(tb.key).length;
    const rows = filterTabList(state.tab);
    const topPost = filterTabList("top_score")[0];

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Top &amp; Notable Posts</h1>
          <div class="view-sub">Scrollable, date-filterable leaderboard (${ctx.span.from} → ${ctx.span.to}). Click any row to auto-load its score curve &amp; comments.</div>
        </div>
        <input id="postsHubSearch" class="input" type="search" placeholder="Filter title, user, domain…" value="${esc(state.query)}" />
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Span Posts</div><div class="kpi-val">${fmtInt(spanPosts)}</div><div class="kpi-note">${days.length}d selected</div></div>
        <div class="kpi-tile"><div class="kpi-label">Real Stickies</div><div class="kpi-val" style="color:var(--amber)">${fmtInt(spanStickies)}</div><div class="kpi-note">${((100 * spanStickies) / Math.max(1, spanPosts)).toFixed(1)}% of span posts</div></div>
        <div class="kpi-tile"><div class="kpi-label">Highest Peak Score</div><div class="kpi-val">${topPost ? fmtInt(topPost.peak_score) : "—"}</div><div class="kpi-note">${topPost ? esc(topPost.day) : ""}</div></div>
        <div class="kpi-tile"><div class="kpi-label">Removals / Nukes / Bans</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(spanRems)}</div><div class="kpi-note">${fmtInt(spanNukes)} nuked · ${fmtInt(spanBanned)} banned</div></div>
      </div>

      <div class="grid-2" style="margin-bottom:14px">
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Weekly Sticky vs Regular Post Score</div>
              <div class="card-sub">Mean peak score of stickied posts vs regular posts across selected weeks</div>
            </div>
          </div>
          <div class="chart-box-sm"><canvas id="postsHubChart"></canvas></div>
        </div>
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Weekly Removals, Nukes &amp; Banned Accounts</div>
              <div class="card-sub">Moderation removals &amp; nukes alongside confirmed weekly account bans</div>
            </div>
          </div>
          <div class="chart-box-sm"><canvas id="postsModChart"></canvas></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="postsHubTabBar">
            ${TABS.map(
              (tb) => `<button class="seg-btn ${tb.key === state.tab ? "active" : ""}" data-t="${tb.key}">${tb.label} (${tabCounts[tb.key]})</button>`
            ).join("")}
          </div>
          <div id="postsHubStatus" class="mono muted" style="font-size:11.5px"></div>
        </div>

        <div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>Post</th>
              <th>User</th>
              <th class="num">Date</th>
              <th class="num">Peak Score</th>
              <th class="num">Comments</th>
              <th class="num">TTL</th>
              <th class="num">Duration</th>
              <th class="num">Lift</th>
            </tr>
          </thead>
          <tbody id="postsHubTbody"></tbody>
        </table></div>
        <div id="postsHubSentinel" class="scroll-sentinel">Loading more posts…</div>
      </div>
    `;

    mountInfiniteList({
      targetEl: el.querySelector("#postsHubTbody"),
      sentinelEl: el.querySelector("#postsHubSentinel"),
      statusEl: el.querySelector("#postsHubStatus"),
      items: rows,
      pageSize: 40,
      emptyHtml: `<tr><td colspan="8" class="muted" style="text-align:center;padding:18px">No matching posts in selected date range.</td></tr>`,
      renderItem: (p) => `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${p.month}">
        <td>
          <span class="post-link">${esc(p.title)}</span>
          ${p.is_stickied ? '<span class="sig-pill sig-power" style="margin-left:4px">sticky</span>' : ""}
          <div class="mono muted" style="font-size:10.5px">${esc(p.domain || "self")}${p.x_handle ? ` · @${esc(p.x_handle)}` : ""}</div>
        </td>
        <td>${authorHtml(p.author, p.tier)}</td>
        <td class="num muted">${p.day}</td>
        <td class="num">${fmtInt(p.peak_score)}</td>
        <td class="num">${fmtInt(p.peak_comments)}</td>
        <td class="num muted">${fmtDurMin(p.ttl_min)}</td>
        <td class="num muted">${fmtDurMin(p.dur_min)}</td>
        <td class="num">${p.lift != null ? `<span class="sig-pill ${p.lift >= 2 ? "sig-power" : ""}">${p.lift}x</span>` : "—"}</td>
      </tr>`,
    });

    const chartOpts = (dualY = false) => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      plugins: {
        legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } },
      },
      scales: {
        x: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        y: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        ...(dualY
          ? { y1: { position: "right", grid: { drawOnChartArea: false }, ticks: { color: "#fb923c", font: { family: "'IBM Plex Mono', monospace", size: 10 } } } }
          : {}),
      },
    });

    renderChart("postsHubChart", {
      type: "line",
      data: {
        labels: weeks.map((w) => w.start_day.slice(5)),
        datasets: [
          {
            label: "Avg Sticky Score",
            data: weeks.map((w) => w.avg_sticky_score),
            borderColor: "#f59e0b",
            backgroundColor: "rgba(245, 158, 11, 0.12)",
            fill: true,
            tension: 0.25,
            pointRadius: 2,
          },
          {
            label: "Avg Regular Score",
            data: weeks.map((w) => w.avg_reg_score),
            borderColor: "#22d3ee",
            tension: 0.25,
            pointRadius: 2,
          },
        ],
      },
      options: chartOpts(false),
    });

    renderChart("postsModChart", {
      type: "bar",
      data: {
        labels: weeks.map((w) => w.start_day.slice(5)),
        datasets: [
          {
            label: "Removals",
            data: weeks.map((w) => w.removals),
            backgroundColor: "rgba(251, 113, 133, 0.32)",
            borderColor: "#fb7185",
            borderWidth: 1,
            yAxisID: "y",
          },
          {
            label: "Nukes",
            data: weeks.map((w) => w.nukes),
            backgroundColor: "rgba(244, 63, 94, 0.72)",
            borderColor: "#f43f5e",
            borderWidth: 1,
            yAxisID: "y",
          },
          {
            type: "line",
            label: "Banned Accounts",
            data: weeks.map((w) => w.departed_banned || 0),
            borderColor: "#fb923c",
            tension: 0.25,
            pointRadius: 2.5,
            yAxisID: "y1",
          },
        ],
      },
      options: chartOpts(true),
    });

    el.querySelectorAll("#postsHubTabBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.tab = b.dataset.t;
        nav?.syncSubtabs?.();
        render(el);
      });
    });
    el.querySelector("#postsHubSearch").addEventListener("input", (e) => {
      state.query = e.target.value;
      render(el);
    });
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
