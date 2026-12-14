// Burners & Walkaways: Asymmetric Visual Dashboard (Tall Square Log-Scale Bubble Map + Clickable Departures/Ban% Chart) + Endless Scroll
// Outcome filter tabs appear strictly underneath the infographics (not duplicated in the sidebar).

import { agePill, authorHtml, endStateBadge, esc, fmtInt, mountInfiniteList, weekStripHtml } from "../api.js";
import { renderChart } from "../charts.js";
import { openAuthorDrawer } from "../drawer.js";
import { urlBind } from "./_ui.js";

const OUTCOME_FILTERS = [
  { key: "all", label: "All Burners & Walkaways" },
  { key: "banned", label: "Banned / Nuked" },
  { key: "muzzled", label: "Auto-Muzzled (Filtered)" },
  { key: "silent", label: "Silent Walkaways" },
  { key: "active", label: "Surging New (Active)" },
];

function addDaysIso(day, delta) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

const LOG_TICKS = new Set([0.5, 1, 2, 3, 5, 10, 20, 30, 50, 100, 200, 300, 500, 1000]);

export function createBurnersView(ctx, nav) {
  const state = {
    outcome: "all",
    sortBy: "gone_days",
    sortDir: 1,
    query: "",
    week: "",
  };
  let container = null;

  function getSubtabs() { return OUTCOME_FILTERS.map(({ key, label }) => ({ key, label })); }
  function getActiveSubtab() { return state.outcome; }
  function setSubtab(key) { state.outcome = key; if (container) render(container); }

  function render(el) {
    container = el;
    const reasons = ctx.reasonsMap || {};
    const fullSpan = ctx.isFullSpan();
    const inRange = (a) => fullSpan || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to);
    const spanAccounts = (ctx.authorTable || []).filter(inRange);

    // Span-accurate KPI counts when a date span is active; full-corpus totals otherwise
    let ec;
    if (fullSpan) {
      ec = ctx.manifest.totals.end_counts || {};
    } else {
      ec = { banned: 0, muzzled: 0, silent: 0, active: 0 };
      for (const a of spanAccounts) {
        const st = a.end_state || "active";
        if (st === "active") ec.active++;
        else if (a.last_day >= ctx.span.from && a.last_day <= ctx.span.to) ec[st] = (ec[st] || 0) + 1;
      }
    }
    const spanBadge = fullSpan ? "" : ' <span class="muted mono" style="font-size:10px">(in span)</span>';

    const candidates = spanAccounts.filter(
      (a) =>
        a.end_state !== "active" ||
        a.burner_score >= 30 ||
        a.burner_rank >= 15 ||
        a.tier === "burner" ||
        (a.tags || []).includes("burner")
    );

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Burners &amp; Walkaways</h1>
          <div class="view-sub">Most recently banned &amp; departed accounts first (${ctx.span.from} → ${ctx.span.to}). Separates mod nukes/wipes, automod filters, and clean departures.</div>
        </div>
      </div>

      <!-- Asymmetric Forensic Dashboard Top: KPIs + Weekly Ban Wave left, Tall Square Bubble Map right -->
      <div class="burners-dash-grid">
        <div class="burners-left-col">
          <div class="grid-2">
            <div class="kpi-tile">
              <div class="kpi-label">Confirmed Banned / Wiped${spanBadge}</div>
              <div class="kpi-val" style="color:var(--rose)">${fmtInt(ec.banned || 0)}</div>
              <div class="kpi-note">${fullSpan ? "final comments wiped by nuke/mod/del" : "departed banned within span"}</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Auto-Muzzled (Filtered)${spanBadge}</div>
              <div class="kpi-val" style="color:var(--orange)">${fmtInt(ec.muzzled || 0)}</div>
              <div class="kpi-note">${fullSpan ? "final comments stuck in communityFilter" : "departed muzzled within span"}</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Silent Walkaways${spanBadge}</div>
              <div class="kpi-val">${fmtInt(ec.silent || 0)}</div>
              <div class="kpi-note">${fullSpan ? "dark ≥10d with clean unbanned tail" : "went dark within span"}</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Still Active Profiled${spanBadge}</div>
              <div class="kpi-val" style="color:var(--emerald)">${fmtInt(ec.active || 0)}</div>
              <div class="kpi-note">seen within last 10 days</div>
            </div>
          </div>

          <div class="card" style="flex:1;display:flex;flex-direction:column">
            <div class="card-head">
              <div>
                <div class="card-title">Weekly Departures &amp; Ban Wave Share (%)</div>
                <div class="card-sub">Stacked outcomes with amber dashed Ban+Muzzle % overlay · <b>click any week bar</b> to filter table below</div>
              </div>
            </div>
            <div class="chart-box-sm" style="flex:1;min-height:210px"><canvas id="brnOutcomeChart"></canvas></div>
          </div>
        </div>

        <div class="card burners-bubble-card">
          <div class="card-head">
            <div>
              <div class="card-title">Lifespan vs Output Intensity — Log Scale (Click Any Dot)</div>
              <div class="card-sub">Top burners per outcome; log axes separate 1-day bursts (top-left) from long-lived regulars; area = total actions</div>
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
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <div id="brnWeekChip"></div>
            <input id="brnSearch" class="input" type="search" placeholder="Search username (e.g. deepstate)…" value="${esc(state.query)}" />
          </div>
        </div>
        <div id="brnStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div class="table-wrap sticky-head"><table class="data">
          <thead>
            <tr>
              <th>User</th>
              <th class="sortable" data-bsort="gone_days" title="Sort by time since banned/departed">Outcome</th>
              <th>Weekly Trajectory</th>
              <th class="num sortable" data-bsort="last_day">First → Last</th>
              <th class="num sortable" data-bsort="volume">Total</th>
              <th class="num sortable" data-bsort="actions_per_day">Act/Day</th>
              <th class="num sortable" data-bsort="rem_rate">Rem %</th>
              <th class="num sortable" data-bsort="nuked">Nuked</th>
              <th>Age</th>
              <th>Lifecycle Signature</th>
            </tr>
          </thead>
          <tbody id="brnTbody"></tbody>
        </table></div>
        <div id="brnSentinel" class="scroll-sentinel">Loading more accounts…</div>
      </div>
    `;

    // Chart 1: Stacked departures + Ban Share % line overlay (click any week bar to cross-filter!)
    const weeks = (ctx.manifest.vitality_weekly || []).filter((w) => w.days_covered >= 5 && ctx.weekInSpan(w.start_day));
    const banPct = weeks.map((w) => {
      const b = (w.departed_banned || 0) + (w.departed_muzzled || 0);
      const tot = b + (w.departed_silent || 0);
      return tot > 0 ? Number(((100 * b) / tot).toFixed(1)) : 0;
    });

    const renderOutcomeChart = () => {
      const sel = state.week;
      const alpha = (w, hi, lo) => (!sel || sel === w.start_day ? hi : lo);
      renderChart("brnOutcomeChart", {
        type: "bar",
        data: {
          labels: weeks.map((w) => w.start_day.slice(5)),
          datasets: [
            { label: "Banned / Wiped", data: weeks.map((w) => w.departed_banned || 0), backgroundColor: weeks.map((w) => `rgba(251, 113, 133, ${alpha(w, 0.85, 0.22)})`), stack: "s", yAxisID: "y" },
            { label: "Auto-Muzzled", data: weeks.map((w) => w.departed_muzzled || 0), backgroundColor: weeks.map((w) => `rgba(251, 146, 60, ${alpha(w, 0.85, 0.22)})`), stack: "s", yAxisID: "y" },
            { label: "Silent Walkaways", data: weeks.map((w) => w.departed_silent || 0), backgroundColor: weeks.map((w) => `rgba(148, 163, 184, ${alpha(w, 0.42, 0.14)})`), stack: "s", yAxisID: "y" },
            { type: "line", label: "Ban+Muzzle %", data: banPct, borderColor: "#f59e0b", borderDash: [4, 3], pointRadius: 2, tension: 0.25, yAxisID: "y1" },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 150 },
          onClick: (_e, els) => {
            if (!els.length) return;
            const wk = weeks[els[0].index]?.start_day;
            if (!wk) return;
            state.week = state.week === wk ? "" : wk;
            renderOutcomeChart();
            draw();
            window.dispatchEvent(new Event("pdw:state"));
          },
          onHover: (e, els) => {
            if (e?.native?.target) e.native.target.style.cursor = els.length ? "pointer" : "default";
          },
          plugins: {
            legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } },
            tooltip: {
              callbacks: {
                footer: () => "Click bar to filter accounts departed this week",
              },
            },
          },
          scales: {
            x: { stacked: true, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y: { stacked: true, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y1: { position: "right", min: 0, max: 100, grid: { drawOnChartArea: false }, ticks: { color: "#f59e0b", callback: (v) => v + "%", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          },
        },
      });
    };
    renderOutcomeChart();

    // Chart 2: Large Square Interactive Log-Scale Lifespan vs Actions/Day bubble chart
    // Rank by burner_rank desc (with recency boost) so the sharpest burners—not just high-volume regulars—populate the map
    const mkBubbles = (st) =>
      candidates
        .filter((a) => a.end_state === st)
        .sort((a, b) => (b.burner_rank || 0) - (a.burner_rank || 0) || (a.gone_days || 0) - (b.gone_days || 0))
        .slice(0, 90)
        .map((a) => {
          const tot = a.posts + a.comments;
          const r = Math.max(4, Math.min(15, Math.log10(Math.max(10, tot)) * 3.6));
          return {
            x: Math.max(1, a.active_days || 1),
            y: Math.max(0.5, a.actions_per_day || 0.5),
            r,
            author: a.author,
            tot,
            gone: a.gone_days || 0,
            st,
          };
        });

    const fmtLogTick = (v) => (LOG_TICKS.has(v) ? String(v) : "");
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
        onHover: (e, els) => {
          if (e?.native?.target) e.native.target.style.cursor = els.length ? "pointer" : "default";
        },
        plugins: {
          legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 11 }, boxWidth: 11 } },
          tooltip: {
            callbacks: {
              label: (c) => {
                const d = c.raw;
                const tail = d.st === "active" ? "active" : `${d.st} · ${d.gone}d ago`;
                return `${d.author}: ${d.y} act/day over ${d.x}d (${fmtInt(d.tot)} total · ${tail})`;
              },
            },
          },
        },
        scales: {
          x: {
            type: "logarithmic",
            min: 0.8,
            title: { display: true, text: "Active Days — Lifespan (log)", color: "#94a3b8", font: { size: 11 } },
            grid: { color: "rgba(35,45,63,0.5)" },
            ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, callback: fmtLogTick },
          },
          y: {
            type: "logarithmic",
            min: 0.5,
            title: { display: true, text: "Actions / Active Day — Intensity (log)", color: "#94a3b8", font: { size: 11 } },
            grid: { color: "rgba(35,45,63,0.5)" },
            ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, callback: fmtLogTick },
          },
        },
      },
    });

    const STATE_ORDER = { banned: 0, muzzled: 1, silent: 2, active: 3 };
    const hdrLabels = new Map(
      Array.from(el.querySelectorAll("th[data-bsort]"), (h) => [h.dataset.bsort, h.textContent.trim()])
    );

    const syncSortHeaders = () => {
      el.querySelectorAll("th[data-bsort]").forEach((h) => {
        const k = h.dataset.bsort;
        const active = state.sortBy === k;
        h.classList.toggle("sorted", active);
        h.textContent = hdrLabels.get(k) + (active ? (state.sortDir === -1 ? " ↓" : " ↑") : "");
      });
    };

    const draw = () => {
      syncSortHeaders();
      const chipEl = el.querySelector("#brnWeekChip");
      const wkStart = state.week;
      const wkEnd = wkStart ? addDaysIso(wkStart, 6) : "";
      if (chipEl) {
        chipEl.innerHTML = wkStart
          ? `<button class="filter-chip" id="clearBrnWeek" title="Clear week filter">Departed: ${wkStart.slice(5)} → ${wkEnd.slice(5)} ✕</button>`
          : "";
        chipEl.querySelector("#clearBrnWeek")?.addEventListener("click", () => {
          state.week = "";
          renderOutcomeChart();
          draw();
          window.dispatchEvent(new Event("pdw:state"));
        });
      }

      const q = state.query.trim().toLowerCase();
      let rows = candidates.filter((a) => {
        if (q && !a.author.toLowerCase().includes(q)) return false;
        if (state.outcome !== "all" && a.end_state !== state.outcome) return false;
        if (wkStart) {
          if (!a.end_state || a.end_state === "active") return false;
          if (a.last_day < wkStart || a.last_day > wkEnd) return false;
        }
        return true;
      });

      const getVal = (a, k) => (k === "volume" ? a.posts + a.comments : a[k] || 0);
      const goneKey = (a) => (a.gone_hours != null ? a.gone_hours : (a.gone_days || 0) * 24);
      rows.sort((a, b) => {
        if (state.sortBy === "gone_days") {
          const aAct = !a.end_state || a.end_state === "active";
          const bAct = !b.end_state || b.end_state === "active";
          if (aAct !== bAct) return aAct ? 1 : -1;
          const gd = state.sortDir * (goneKey(a) - goneKey(b));
          if (gd) return gd;
          const st = (STATE_ORDER[a.end_state] ?? 3) - (STATE_ORDER[b.end_state] ?? 3);
          if (st) return st;
          const br = (b.burner_rank || 0) - (a.burner_rank || 0);
          if (br) return br;
          return (b.posts + b.comments) - (a.posts + a.comments);
        }
        if (state.sortBy === "last_day") return state.sortDir * String(a.last_day || "").localeCompare(String(b.last_day || ""));
        return state.sortDir * (getVal(a, state.sortBy) - getVal(b, state.sortBy));
      });

      mountInfiniteList({
        targetEl: el.querySelector("#brnTbody"),
        sentinelEl: el.querySelector("#brnSentinel"),
        statusEl: el.querySelector("#brnStatus"),
        items: rows,
        pageSize: 40,
        renderItem: (a) => `<tr>
          <td>${authorHtml(a.author, a.tier, a)}</td>
          <td>${endStateBadge(a.end_state, a.gone_days, a.gone_hours)}</td>
          <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
          <td class="num muted">${a.first_day.slice(5)} → ${a.last_day.slice(5)}</td>
          <td class="num">${fmtInt(a.posts + a.comments)}</td>
          <td class="num">${a.actions_per_day}</td>
          <td class="num">${a.rem_rate >= 12 ? `<span style="color:var(--rose)">${a.rem_rate}%</span>` : a.rem_rate + "%"}</td>
          <td class="num">${a.nuked ? `<span style="color:var(--rose)">${fmtInt(a.nuked)}</span>` : "0"}</td>
          <td>${agePill(a.joined)}</td>
          <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[2] || "")}</td>
        </tr>`,
      });
    };

    el.querySelectorAll("#brnFilterBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.outcome = b.dataset.out;
        el.querySelectorAll("#brnFilterBar .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        draw();
        nav?.syncSubtabs?.();
      });
    });
    el.querySelector("#brnSearch").addEventListener("input", (e) => {
      state.query = e.target.value;
      draw();
    });
    el.querySelectorAll("th[data-bsort]").forEach((hdr) => {
      hdr.addEventListener("click", () => {
        const k = hdr.dataset.bsort;
        if (state.sortBy === k) state.sortDir *= -1;
        else {
          state.sortBy = k;
          state.sortDir = k === "gone_days" ? 1 : -1;
        }
        draw();
      });
    });

    draw();
  }

  const urlState = urlBind(state, { sortBy: "s", sortDir: "n", query: "s", week: "s" });
  return { render, getUrlState: urlState.getUrlState, setUrlState: urlState.setUrlState, getSubtabs, getActiveSubtab, setSubtab };
}
