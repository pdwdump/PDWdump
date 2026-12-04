// Burners & Walkaways: Asymmetric Visual Dashboard (Tall Square Bubble Map + Departures/Ban% Chart) + Endless Scroll
// Outcome filter tabs appear strictly underneath the infographics (not duplicated in the sidebar).

import { agePill, authorHtml, endStateBadge, esc, fmtInt, mountInfiniteList, weekStripHtml } from "../api.js";
import { renderChart } from "../charts.js";
import { openAuthorDrawer } from "../drawer.js";

const OUTCOME_FILTERS = [
  { key: "all", label: "All Burners & Walkaways" },
  { key: "banned", label: "Banned / Nuked" },
  { key: "muzzled", label: "Auto-Muzzled (Filtered)" },
  { key: "silent", label: "Silent Walkaways" },
  { key: "active", label: "Surging New (Active)" },
];

export function createBurnersView(ctx, nav) {
  const state = {
    outcome: "all",
    sortBy: "recent_impact", // recent_impact | recent_date | burner_score | volume | nukes
    query: "",
  };
  let container = null;

  // Keep sub-tabs strictly underneath the infographics rather than in the sidebar
  function getSubtabs() { return []; }
  function getActiveSubtab() { return state.outcome; }
  function setSubtab(key) { state.outcome = key; if (container) render(container); }

  function render(el) {
    container = el;
    const ec = ctx.manifest.totals.end_counts || {};
    const pool = ctx.roleAuthors.burners || [];
    const inRange = (a) => ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to);
    const candidates = pool.filter(inRange);

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Burners &amp; Walkaways</h1>
          <div class="view-sub">Most recent and consequential account bursts first (${ctx.span.from} → ${ctx.span.to}). Separates mod nukes/wipes, automod filters, and clean departures.</div>
        </div>
      </div>

      <!-- Asymmetric Forensic Dashboard Top: KPIs + Weekly Ban Wave left, Tall Square Bubble Map right -->
      <div class="burners-dash-grid">
        <div class="burners-left-col">
          <div class="grid-2">
            <div class="kpi-tile">
              <div class="kpi-label">Confirmed Banned / Wiped</div>
              <div class="kpi-val" style="color:var(--rose)">${fmtInt(ec.banned || 0)}</div>
              <div class="kpi-note">final comments wiped by nuke/mod/del</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Auto-Muzzled (Filtered)</div>
              <div class="kpi-val" style="color:var(--orange)">${fmtInt(ec.muzzled || 0)}</div>
              <div class="kpi-note">final comments stuck in communityFilter</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Silent Walkaways</div>
              <div class="kpi-val">${fmtInt(ec.silent || 0)}</div>
              <div class="kpi-note">dark ≥10d with clean unbanned tail</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Still Active Profiled</div>
              <div class="kpi-val" style="color:var(--emerald)">${fmtInt(ec.active || 0)}</div>
              <div class="kpi-note">seen within last 10 days</div>
            </div>
          </div>

          <div class="card" style="flex:1;display:flex;flex-direction:column">
            <div class="card-head">
              <div>
                <div class="card-title">Weekly Departures &amp; Ban Wave Share (%)</div>
                <div class="card-sub">Stacked outcomes with amber dashed Ban+Muzzle % overlay</div>
              </div>
            </div>
            <div class="chart-box-sm" style="flex:1;min-height:210px"><canvas id="brnOutcomeChart"></canvas></div>
          </div>
        </div>

        <div class="card burners-bubble-card">
          <div class="card-head">
            <div>
              <div class="card-title">Lifespan vs Output Intensity (Click Any Dot)</div>
              <div class="card-sub">Short-lived high-intensity burners cluster top-left; bubble area = total posts + comments</div>
            </div>
          </div>
          <div class="burners-bubble-box"><canvas id="brnBubbleChart"></canvas></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="brnFilterBar">
            ${OUTCOME_FILTERS.map(
              (f) => `<button class="seg-btn ${f.key === state.outcome ? "active" : ""}" data-out="${f.key}">${f.label}</button>`
            ).join("")}
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <input id="brnSearch" class="input" type="search" placeholder="Search username (e.g. deepstate)…" value="${esc(state.query)}" />
            <select id="brnSort" class="input">
              <option value="recent_impact" ${state.sortBy === "recent_impact" ? "selected" : ""}>Sort: Recent &amp; Consequential</option>
              <option value="recent_date" ${state.sortBy === "recent_date" ? "selected" : ""}>Sort: Most Recently Vanished</option>
              <option value="burner_score" ${state.sortBy === "burner_score" ? "selected" : ""}>Sort: Burner Intensity</option>
              <option value="volume" ${state.sortBy === "volume" ? "selected" : ""}>Sort: Total Actions</option>
              <option value="nukes" ${state.sortBy === "nukes" ? "selected" : ""}>Sort: Total Nukes</option>
            </select>
          </div>
        </div>
        <div id="brnStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>User</th>
              <th>Outcome</th>
              <th>Weekly Trajectory</th>
              <th class="num">First → Last</th>
              <th class="num">Total</th>
              <th class="num">Act/Day</th>
              <th class="num">Rem %</th>
              <th class="num">Nuked</th>
              <th>Age</th>
              <th>Lifecycle Signature</th>
            </tr>
          </thead>
          <tbody id="brnTbody"></tbody>
        </table></div>
        <div id="brnSentinel" class="scroll-sentinel">Loading more accounts…</div>
      </div>
    `;

    // Chart 1: Stacked departures + Ban Share % line overlay
    const weeks = (ctx.manifest.vitality_weekly || []).filter((w) => w.days_covered >= 5 && ctx.weekInSpan(w.start_day));
    const banPct = weeks.map((w) => {
      const b = (w.departed_banned || 0) + (w.departed_muzzled || 0);
      const tot = b + (w.departed_silent || 0);
      return tot > 0 ? Number(((100 * b) / tot).toFixed(1)) : 0;
    });
    renderChart("brnOutcomeChart", {
      type: "bar",
      data: {
        labels: weeks.map((w) => w.start_day.slice(5)),
        datasets: [
          { label: "Banned / Wiped", data: weeks.map((w) => w.departed_banned || 0), backgroundColor: "rgba(251, 113, 133, 0.8)", stack: "s", yAxisID: "y" },
          { label: "Auto-Muzzled", data: weeks.map((w) => w.departed_muzzled || 0), backgroundColor: "rgba(251, 146, 60, 0.8)", stack: "s", yAxisID: "y" },
          { label: "Silent Walkaways", data: weeks.map((w) => w.departed_silent || 0), backgroundColor: "rgba(148, 163, 184, 0.35)", stack: "s", yAxisID: "y" },
          { type: "line", label: "Ban+Muzzle %", data: banPct, borderColor: "#f59e0b", borderDash: [4, 3], pointRadius: 2, tension: 0.25, yAxisID: "y1" },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 180 },
        plugins: {
          legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } },
        },
        scales: {
          x: { stacked: true, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y: { stacked: true, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y1: { position: "right", min: 0, max: 100, grid: { drawOnChartArea: false }, ticks: { color: "#f59e0b", callback: (v) => v + "%", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        },
      },
    });

    // Chart 2: Large Square Interactive Lifespan vs Actions/Day bubble chart
    const mkBubbles = (st) =>
      candidates
        .filter((a) => a.end_state === st)
        .slice(0, 80)
        .map((a) => {
          const tot = a.posts + a.comments;
          const r = Math.max(4, Math.min(16, Math.log10(Math.max(10, tot)) * 3.8));
          return { x: a.active_days || 1, y: Math.min(120, a.actions_per_day || 0), r, author: a.author, tot };
        });

    renderChart("brnBubbleChart", {
      type: "bubble",
      data: {
        datasets: [
          { label: "Banned", data: mkBubbles("banned"), backgroundColor: "rgba(251, 113, 133, 0.65)", borderColor: "#fb7185" },
          { label: "Muzzled", data: mkBubbles("muzzled"), backgroundColor: "rgba(251, 146, 60, 0.65)", borderColor: "#fb923c" },
          { label: "Silent", data: mkBubbles("silent"), backgroundColor: "rgba(148, 163, 184, 0.45)", borderColor: "#94a3b8" },
          { label: "Surging Active", data: mkBubbles("active"), backgroundColor: "rgba(52, 211, 153, 0.65)", borderColor: "#34d399" },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 180 },
        onClick: (_e, els, chart) => {
          if (!els.length) return;
          const pt = chart.data.datasets[els[0].datasetIndex].data[els[0].index];
          if (pt?.author) openAuthorDrawer(pt.author);
        },
        plugins: {
          legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 11 }, boxWidth: 11 } },
          tooltip: {
            callbacks: {
              label: (c) => {
                const d = c.raw;
                return `${d.author}: ${d.y} act/day over ${d.x}d (${fmtInt(d.tot)} total)`;
              },
            },
          },
        },
        scales: {
          x: { title: { display: true, text: "Active Days (Lifespan)", color: "#94a3b8", font: { size: 11 } }, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10.5 } } },
          y: { title: { display: true, text: "Actions / Active Day (Intensity)", color: "#94a3b8", font: { size: 11 } }, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10.5 } } },
        },
      },
    });

    const draw = () => {
      const q = state.query.trim().toLowerCase();
      let rows = candidates.filter((a) => {
        if (q && !a.author.toLowerCase().includes(q)) return false;
        if (state.outcome !== "all" && a.end_state !== state.outcome) return false;
        return true;
      });

      const sorters = {
        recent_impact: (a, b) => b.burner_rank - a.burner_rank || b.last_day.localeCompare(a.last_day),
        recent_date: (a, b) =>
          (a.end_state === "active" ? 1 : 0) - (b.end_state === "active" ? 1 : 0) ||
          b.last_day.localeCompare(a.last_day) ||
          b.burner_score - a.burner_score,
        burner_score: (a, b) => b.burner_score - a.burner_score || b.actions_per_day - a.actions_per_day,
        volume: (a, b) => b.posts + b.comments - (a.posts + a.comments),
        nukes: (a, b) => b.nuked - a.nuked || b.removed - a.removed,
      };
      rows.sort(sorters[state.sortBy] || sorters.recent_impact);

      mountInfiniteList({
        targetEl: el.querySelector("#brnTbody"),
        sentinelEl: el.querySelector("#brnSentinel"),
        statusEl: el.querySelector("#brnStatus"),
        items: rows,
        pageSize: 40,
        renderItem: (a) => `<tr>
          <td>${authorHtml(a.author, a.tier, a)}</td>
          <td>${endStateBadge(a.end_state, a.gone_days)}</td>
          <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
          <td class="num muted">${a.first_day.slice(5)} → ${a.last_day.slice(5)}</td>
          <td class="num">${fmtInt(a.posts + a.comments)}</td>
          <td class="num">${a.actions_per_day}</td>
          <td class="num">${a.rem_rate >= 12 ? `<span style="color:var(--rose)">${a.rem_rate}%</span>` : a.rem_rate + "%"}</td>
          <td class="num">${a.nuked ? `<span style="color:var(--rose)">${fmtInt(a.nuked)}</span>` : "0"}</td>
          <td>${agePill(a.joined)}</td>
          <td class="muted" style="font-size:11.5px">${esc((a.burner_reasons || a.shadow_reasons || []).join(" · "))}</td>
        </tr>`,
      });
    };

    el.querySelectorAll("#brnFilterBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.outcome = b.dataset.out;
        el.querySelectorAll("#brnFilterBar .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        draw();
      });
    });
    el.querySelector("#brnSearch").addEventListener("input", (e) => {
      state.query = e.target.value;
      draw();
    });
    el.querySelector("#brnSort").addEventListener("change", (e) => {
      state.sortBy = e.target.value;
      draw();
    });

    draw();
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
