// Timespan Explorer: Smart Chart Granularity (Hourly for 1–7d, Daily for 8–45d, Weekly for >45d) + Left/Right Jog Arrows + Calendar + Top Posts & Most Discussed

import {
  authorHtml,
  esc,
  fmtDurMin,
  fmtInt,
  loadDay,
  mountInfiniteList,
} from "../api.js";
import { renderChart, renderHourlyChart } from "../charts.js";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function addDays(dayStr, delta) {
  const d = new Date(dayStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function createDailyView(ctx, nav) {
  const daysList = ctx.manifest.calendar || [];
  const dayMap = new Map(daysList.map((d) => [d.day, d]));
  const months = ctx.manifest.months || [];
  const minDay = daysList[0]?.day || "";
  const latestDay = daysList[daysList.length - 1]?.day || "";
  const default7dFrom = daysList[Math.max(0, daysList.length - 7)]?.day || minDay;

  const state = {
    preset: "7d", // 7d | 14d | 30d | 1d | all | custom
    from: default7dFrom,
    to: latestDay,
    pickerMonth: latestDay ? latestDay.slice(0, 7) : months[0],
    tab: "top_posts", // top_posts | most_discussed | stickies | top_comments | anomalies | removals
    query: "",
  };

  let container = null;
  let loadSeq = 0;

  function getSubtabs() {
    return [
      { key: "top_posts", label: "Top Posts" },
      { key: "most_discussed", label: "Most Comments" },
      { key: "stickies", label: "Stickies" },
      { key: "top_comments", label: "Top Comments" },
      { key: "anomalies", label: "Vote Anomalies" },
      { key: "removals", label: "Removals & Bans" },
    ];
  }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) {
    state.tab = key;
    if (container) renderContent();
  }

  function applyPreset(preset) {
    state.preset = preset;
    if (preset === "all") {
      state.from = minDay;
      state.to = latestDay;
    } else if (preset === "1d") {
      state.from = state.to || latestDay;
      state.to = state.from;
    } else if (preset === "7d" || preset === "14d" || preset === "30d") {
      const n = parseInt(preset, 10);
      const slice = daysList.slice(-n);
      state.from = slice[0]?.day || minDay;
      state.to = latestDay;
    }
    state.pickerMonth = state.to.slice(0, 7);
  }

  function jogSpan(dir) {
    const spanLen = Math.max(1, getSpanDays().length);
    const step = state.preset === "1d" ? 1 : state.preset === "7d" ? 7 : state.preset === "14d" ? 14 : state.preset === "30d" ? 30 : spanLen;
    let newFrom = addDays(state.from, dir * step);
    let newTo = addDays(state.to, dir * step);
    if (newFrom < minDay) {
      newFrom = minDay;
      newTo = addDays(minDay, step - 1);
      if (newTo > latestDay) newTo = latestDay;
    }
    if (newTo > latestDay) {
      newTo = latestDay;
      newFrom = addDays(latestDay, -(step - 1));
      if (newFrom < minDay) newFrom = minDay;
    }
    state.from = newFrom;
    state.to = newTo;
    state.pickerMonth = state.to.slice(0, 7);
    if (container) render(container);
  }

  function selectDay(day) {
    if (!dayMap.has(day)) return;
    state.preset = "1d";
    state.from = day;
    state.to = day;
    state.pickerMonth = day.slice(0, 7);
    if (container) render(container);
  }

  function stepMonth(delta) {
    const idx = months.indexOf(state.pickerMonth);
    const nextYm = months[idx + delta];
    if (!nextYm) return;
    state.pickerMonth = nextYm;
    if (container) render(container);
  }

  function getSpanDays() {
    return daysList.filter((d) => d.day >= state.from && d.day <= state.to);
  }

  function render(el) {
    container = el;
    const spanDays = getSpanDays();
    const canJogBack = state.from > minDay;
    const canJogFwd = state.to < latestDay;
    const jogStepLbl = state.preset === "1d" ? "1d" : state.preset === "7d" ? "7d" : state.preset === "14d" ? "14d" : state.preset === "30d" ? "30d" : `${spanDays.length}d`;

    const totPosts = spanDays.reduce((s, d) => s + d.posts, 0);
    const totCmts = spanDays.reduce((s, d) => s + d.comments, 0);
    const totStickies = spanDays.reduce((s, d) => s + d.stickies, 0);
    const totRems = spanDays.reduce((s, d) => s + d.removals, 0);
    const totNukes = spanDays.reduce((s, d) => s + d.nukes, 0);
    const totBanned = spanDays.reduce((s, d) => s + (d.banned_users || 0), 0);

    const ym = state.pickerMonth;
    const y = Number(ym.slice(0, 4));
    const mIdx = Number(ym.slice(5, 7)) - 1;
    const firstDow = (new Date(Date.UTC(y, mIdx, 1)).getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(y, mIdx + 1, 0)).getUTCDate();
    const maxRem = Math.max(1, ...daysList.map((d) => d.removals || 0));

    let cells = "";
    for (let i = 0; i < firstDow; i++) cells += `<div class="cal-cell empty"></div>`;
    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const ds = `${ym}-${String(dayNum).padStart(2, "0")}`;
      const info = dayMap.get(ds);
      if (!info) {
        cells += `<div class="cal-cell empty" style="opacity:0.2">${dayNum}</div>`;
        continue;
      }
      const inRange = ds >= state.from && ds <= state.to;
      const alpha = info.removals === 0 ? 0.06 : Math.min(0.85, 0.14 + 0.7 * Math.sqrt(info.removals / maxRem));
      const tip = `${ds} | ${info.comments} cmts | ${info.posts} posts | ${info.removals} rem | ${info.banned_users || 0} banned`;
      cells += `<div class="cal-cell ${inRange ? "selected" : ""}" data-day="${ds}" style="background:rgba(245, 158, 11, ${alpha.toFixed(2)})" title="${esc(tip)}">${dayNum}</div>`;
    }

    container.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Timespan Explorer</h1>
          <div class="view-sub">Auto-scales chart granularity (Hourly for 1–7d · Daily for 8–45d · Weekly for &gt;45d). Use ‹ / › arrows to step across windows.</div>
        </div>
        <input id="tsSearch" class="input" type="search" placeholder="Filter titles, users, text…" value="${esc(state.query)}" />
      </div>

      <!-- Dedicated Timespan Selector + Jog Arrows + Compact Month Calendar -->
      <div class="card" style="margin-bottom:14px">
        <div class="daily-top-grid">
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px">
              <button class="btn btn-sm" id="tsPrevMonth" title="Previous month">‹</button>
              <select id="tsMonthSel" class="input" style="flex:1;text-align:center;padding:4px 6px">
                ${months
                  .map((m) => {
                    const mi = Number(m.slice(5, 7)) - 1;
                    return `<option value="${m}" ${m === ym ? "selected" : ""}>${MONTH_NAMES[mi]} ${m.slice(0, 4)}</option>`;
                  })
                  .join("")}
              </select>
              <button class="btn btn-sm" id="tsNextMonth" title="Next month">›</button>
            </div>
            <div class="cal-dow-row">${["M", "T", "W", "T", "F", "S", "S"].map((x) => `<div class="cal-dow">${x}</div>`).join("")}</div>
            <div class="cal-days-grid">${cells}</div>
            <div class="mono muted" style="font-size:10px;margin-top:6px;text-align:center">Click any day to isolate 24h view</div>
          </div>

          <div style="display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <div class="seg-bar" id="tsPresetBar">
                  ${[
                    ["7d", "Past 7d"],
                    ["14d", "Past 14d"],
                    ["30d", "Past 30d"],
                    ["1d", "Single Day"],
                    ["all", "All"],
                  ]
                    .map(([k, lbl]) => `<button class="seg-btn ${state.preset === k ? "active" : ""}" data-preset="${k}">${lbl}</button>`)
                    .join("")}
                </div>
                ${
                  state.preset !== "all"
                    ? `<div style="display:inline-flex;gap:4px">
                        <button class="btn btn-sm" id="tsJogBack" ${canJogBack ? "" : "disabled"} title="Jog back ${jogStepLbl}">‹ ${jogStepLbl}</button>
                        <button class="btn btn-sm" id="tsJogFwd" ${canJogFwd ? "" : "disabled"} title="Jog forward ${jogStepLbl}">${jogStepLbl} ›</button>
                      </div>`
                    : ""
                }
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <input type="date" id="tsFrom" class="input" value="${state.from}" min="${minDay}" max="${latestDay}" />
                <span class="muted">→</span>
                <input type="date" id="tsTo" class="input" value="${state.to}" min="${minDay}" max="${latestDay}" />
                <span class="mono muted" style="font-size:11px">${spanDays.length}d</span>
              </div>
            </div>

            <div class="grid-5">
              <div class="kpi-tile"><div class="kpi-label">Posts</div><div class="kpi-val">${fmtInt(totPosts)}</div><div class="kpi-note">${fmtInt(Math.round(totPosts / Math.max(1, spanDays.length)))}/day</div></div>
              <div class="kpi-tile"><div class="kpi-label">Comments</div><div class="kpi-val">${fmtInt(totCmts)}</div><div class="kpi-note">${fmtInt(Math.round(totCmts / Math.max(1, spanDays.length)))}/day</div></div>
              <div class="kpi-tile"><div class="kpi-label">Stickies</div><div class="kpi-val" style="color:var(--amber)">${fmtInt(totStickies)}</div><div class="kpi-note">${(totStickies / Math.max(1, spanDays.length)).toFixed(1)}/day</div></div>
              <div class="kpi-tile"><div class="kpi-label">Cmts Removed</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(totRems)}</div><div class="kpi-note">${fmtInt(totNukes)} nuked</div></div>
              <div class="kpi-tile"><div class="kpi-label">Users Banned</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(totBanned)}</div><div class="kpi-note">banned or muzzled</div></div>
            </div>
          </div>
        </div>
      </div>

      <div id="tsBodyWrap"></div>
    `;

    container.querySelector("#tsPrevMonth").addEventListener("click", () => stepMonth(-1));
    container.querySelector("#tsNextMonth").addEventListener("click", () => stepMonth(1));
    container.querySelector("#tsMonthSel").addEventListener("change", (e) => {
      state.pickerMonth = e.target.value;
      render(container);
    });
    container.querySelectorAll(".cal-cell[data-day]").forEach((c) => {
      c.addEventListener("click", () => selectDay(c.dataset.day));
    });
    container.querySelectorAll("#tsPresetBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        applyPreset(b.dataset.preset);
        render(container);
      });
    });
    const jb = container.querySelector("#tsJogBack");
    const jf = container.querySelector("#tsJogFwd");
    if (jb) jb.addEventListener("click", () => jogSpan(-1));
    if (jf) jf.addEventListener("click", () => jogSpan(1));
    container.querySelector("#tsFrom").addEventListener("change", (e) => {
      if (!e.target.value) return;
      state.from = e.target.value;
      if (state.from > state.to) state.to = state.from;
      state.preset = state.from === state.to ? "1d" : "custom";
      render(container);
    });
    container.querySelector("#tsTo").addEventListener("change", (e) => {
      if (!e.target.value) return;
      state.to = e.target.value;
      if (state.to < state.from) state.from = state.to;
      state.preset = state.from === state.to ? "1d" : "custom";
      render(container);
    });
    container.querySelector("#tsSearch").addEventListener("input", (e) => {
      state.query = e.target.value;
      renderContent();
    });

    renderContent();
  }

  async function renderContent() {
    const mySeq = ++loadSeq;
    const wrap = container.querySelector("#tsBodyWrap");
    const spanDays = getSpanDays();
    const isHourlyMode = spanDays.length <= 7;
    const isWeeklyMode = spanDays.length > 45;
    const inLocalSpan = (d) => d && d >= state.from && d <= state.to;

    const daysToFetch = spanDays.length <= 14 ? spanDays.map((d) => d.day) : spanDays.slice(-7).map((d) => d.day);
    wrap.innerHTML = `<div class="card mono muted" style="text-align:center;padding:22px">Loading timespan data (${state.from} → ${state.to})…</div>`;
    const dossiers = await Promise.all(daysToFetch.map((d) => loadDay(d).catch(() => null)));
    if (mySeq !== loadSeq) return;
    const validDossiers = dossiers.filter(Boolean);

    const hub = ctx.manifest.posts_hub || {};
    const rOps = ctx.manifest.radar || {};
    const q = state.query.trim().toLowerCase();
    const matchText = (...fields) => !q || fields.some((f) => String(f || "").toLowerCase().includes(q));

    const dedupPosts = (arr, sortField) => {
      const seen = new Set();
      const out = [];
      for (const p of arr) {
        if (!p || seen.has(p.id)) continue;
        seen.add(p.id);
        out.push(p);
      }
      return out.sort((a, b) => (b[sortField] || 0) - (a[sortField] || 0));
    };

    const dossierTopPosts = validDossiers.flatMap((d) => d.top_posts || []);
    const dossierMostDisc = validDossiers.flatMap((d) => d.most_discussed || []);
    const hubTopPosts = (hub.top_score || []).filter((p) => inLocalSpan(p.day));
    const hubMostDisc = (hub.top_comments || []).filter((p) => inLocalSpan(p.day));

    const topPosts = dedupPosts([...dossierTopPosts, ...hubTopPosts], "peak_score").filter((p) =>
      matchText(p.title, p.author, p.domain)
    );
    const mostDiscussed = dedupPosts([...dossierMostDisc, ...hubMostDisc], "peak_comments").filter((p) =>
      matchText(p.title, p.author, p.domain)
    );
    const allStickies = validDossiers
      .flatMap((d) => (d.stickies || []).map((p) => ({ ...p, day: d.day, month: d.month })))
      .filter((p) => matchText(p.title, p.author, p.domain))
      .sort((a, b) => b.peak_score - a.peak_score);
    const allTopCmts = validDossiers
      .flatMap((d) => (d.top_comments || []).map((c) => ({ ...c, day: d.day, month: d.month })))
      .filter((c) => matchText(c.text, c.author, c.post_title))
      .sort((a, b) => b.score - a.score);
    const allRemovals = validDossiers
      .flatMap((d) => (d.removals || []).map((rm) => ({ ...rm, day: d.day, month: d.month })))
      .filter((rm) => matchText(rm.snippet, rm.author, rm.post_title, rm.source));
    const allBannedUsers = validDossiers
      .flatMap((d) => (d.banned_users || []).map((u) => ({ ...u, day: d.day })))
      .filter((u) => matchText(u.author));

    const spanSilent = (rOps.silent_boosts || []).filter((p) => inLocalSpan(p.day) && matchText(p.title, p.author));
    const spanFlat = (rOps.flat_jumps || []).filter((p) => inLocalSpan(p.day) && matchText(p.title, p.author));
    const spanSpikes = (rOps.fast_comment_spikes || []).filter((sp) => inLocalSpan(sp.day) && matchText(sp.snippet, sp.author, sp.post_title));

    const tabs = [
      { key: "top_posts", label: `Top Posts (${topPosts.length})` },
      { key: "most_discussed", label: `Most Comments (${mostDiscussed.length})` },
      { key: "stickies", label: `Stickies (${allStickies.length})` },
      { key: "top_comments", label: `Top Comments (${allTopCmts.length})` },
      { key: "anomalies", label: `Vote Anomalies (${spanSilent.length + spanFlat.length + spanSpikes.length})` },
      { key: "removals", label: `Removals & Bans (${allRemovals.length} · ${allBannedUsers.length} users)` },
    ];

    const chartHeading = isHourlyMode
      ? `Hourly Activity, Stickies & Comment Removals (${esc(state.from)}${spanDays.length > 1 ? ` → ${esc(state.to)}` : ""})`
      : isWeeklyMode
      ? `Weekly Activity, Comment Removals & User Bans (${esc(state.from)} → ${esc(state.to)})`
      : `Daily Activity, Comment Removals & User Bans (${esc(state.from)} → ${esc(state.to)})`;

    wrap.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div class="card-title">${chartHeading}</div>
          <div id="tsStatus" class="mono muted" style="font-size:11.5px"></div>
        </div>
        <div class="chart-box-sm" style="margin-bottom:14px"><canvas id="tsMainChart"></canvas></div>

        <div style="margin-bottom:12px">
          <div class="seg-bar" id="tsTabBar">
            ${tabs.map((t) => `<button class="seg-btn ${t.key === state.tab ? "active" : ""}" data-tab="${t.key}">${t.label}</button>`).join("")}
          </div>
        </div>
        <div id="tsTabBody"></div>
      </div>
    `;

    // Smart Chart Granularity: Hourly (1–7d) | Daily (8–45d) | Weekly (>45d)
    if (spanDays.length === 1 && validDossiers[0]) {
      renderHourlyChart("tsMainChart", validDossiers[0].hourly);
    } else if (isHourlyMode && validDossiers.length) {
      const labels = [];
      const cmts = [];
      const posts = [];
      const rems = [];
      const stickies = [];
      for (const d of validDossiers) {
        const md = d.day.slice(5);
        for (let h = 0; h < 24; h++) {
          labels.push(`${md} ${String(h).padStart(2, "0")}h`);
          cmts.push((d.hourly?.comments || [])[h] || 0);
          posts.push((d.hourly?.posts || [])[h] || 0);
          rems.push((d.hourly?.removals || [])[h] || 0);
          stickies.push((d.hourly?.stickies || [])[h] || 0);
        }
      }
      renderChart("tsMainChart", {
        type: "bar",
        data: {
          labels,
          datasets: [
            { label: "Comments/hr", data: cmts, backgroundColor: "rgba(34, 211, 238, 0.32)", borderColor: "#22d3ee", borderWidth: 1, yAxisID: "y" },
            { label: "Posts/hr", data: posts, backgroundColor: "rgba(167, 139, 250, 0.42)", borderColor: "#a78bfa", borderWidth: 1, yAxisID: "y" },
            { type: "line", label: "Removals/hr", data: rems, borderColor: "#fb7185", backgroundColor: "rgba(251, 113, 133, 0.14)", fill: true, tension: 0.2, pointRadius: 0, borderWidth: 1.8, yAxisID: "y1" },
            { type: "line", label: "Stickies/hr", data: stickies, borderColor: "#f59e0b", borderDash: [4, 3], tension: 0.2, pointRadius: 0, borderWidth: 1.4, yAxisID: "y1" },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 180 },
          plugins: { legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } } },
          scales: {
            x: { grid: { color: "rgba(35,45,63,0.35)" }, ticks: { maxTicksLimit: 14, color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y1: { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, ticks: { color: "#fb7185", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          },
        },
      });
    } else if (isWeeklyMode) {
      const wkRows = (ctx.manifest.vitality_weekly || []).filter((w) => w.start_day <= state.to && addDays(w.start_day, 6) >= state.from);
      renderChart("tsMainChart", {
        type: "bar",
        data: {
          labels: wkRows.map((w) => w.start_day.slice(5)),
          datasets: [
            { label: "Weekly Comments", data: wkRows.map((w) => w.comments), backgroundColor: "rgba(34, 211, 238, 0.30)", borderColor: "#22d3ee", borderWidth: 1, yAxisID: "y" },
            { label: "Weekly Posts", data: wkRows.map((w) => w.posts), backgroundColor: "rgba(167, 139, 250, 0.42)", borderColor: "#a78bfa", borderWidth: 1, yAxisID: "y" },
            { type: "line", label: "Weekly Removals", data: wkRows.map((w) => w.removals), borderColor: "#fb7185", backgroundColor: "rgba(251, 113, 133, 0.14)", fill: true, tension: 0.22, pointRadius: 2, yAxisID: "y1" },
            { type: "line", label: "Weekly Bans", data: wkRows.map((w) => (w.departed_banned || 0) + (w.departed_muzzled || 0)), borderColor: "#f59e0b", borderDash: [4, 3], tension: 0.22, pointRadius: 2, yAxisID: "y1" },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 180 },
          plugins: { legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } } },
          scales: {
            x: { grid: { color: "rgba(35,45,63,0.45)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y1: { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, ticks: { color: "#fb7185", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          },
        },
      });
    } else {
      renderChart("tsMainChart", {
        type: "bar",
        data: {
          labels: spanDays.map((d) => d.day.slice(5)),
          datasets: [
            { label: "Comments", data: spanDays.map((d) => d.comments), backgroundColor: "rgba(34, 211, 238, 0.30)", borderColor: "#22d3ee", borderWidth: 1, yAxisID: "y" },
            { label: "Posts", data: spanDays.map((d) => d.posts), backgroundColor: "rgba(167, 139, 250, 0.42)", borderColor: "#a78bfa", borderWidth: 1, yAxisID: "y" },
            { type: "line", label: "Comment Removals", data: spanDays.map((d) => d.removals), borderColor: "#fb7185", backgroundColor: "rgba(251, 113, 133, 0.14)", fill: true, tension: 0.22, pointRadius: 2.5, yAxisID: "y1" },
            { type: "line", label: "Users Banned/Muzzled", data: spanDays.map((d) => d.banned_users || 0), borderColor: "#f59e0b", borderDash: [4, 3], tension: 0.22, pointRadius: 2.5, yAxisID: "y1" },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 180 },
          plugins: { legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } } },
          scales: {
            x: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y: { grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
            y1: { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, ticks: { color: "#fb7185", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          },
        },
      });
    }

    const tb = wrap.querySelector("#tsTabBody");
    const statusEl = wrap.querySelector("#tsStatus");

    const renderPostTable = (list) => {
      tb.innerHTML = `<div class="table-wrap"><table class="data">
        <thead><tr><th>Post</th><th>User</th><th class="num">Date</th><th class="num">Peak Score</th><th class="num">Comments</th><th class="num">TTL</th><th class="num">Lift</th></tr></thead>
        <tbody id="tsTbody"></tbody>
      </table></div><div id="tsSentinel" class="scroll-sentinel">Loading more…</div>`;
      mountInfiniteList({
        targetEl: tb.querySelector("#tsTbody"),
        sentinelEl: tb.querySelector("#tsSentinel"),
        statusEl,
        items: list,
        pageSize: 40,
        emptyHtml: `<tr><td colspan="7" class="muted" style="text-align:center;padding:16px">No posts matched this timespan.</td></tr>`,
        renderItem: (p) => `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${p.month}">
          <td><span class="post-link">${esc(p.title)}</span> ${p.is_stickied ? '<span class="sig-pill sig-power">sticky</span>' : ""}<div class="mono muted" style="font-size:10.5px">${esc(p.domain || "self")}${p.x_handle ? ` · @${esc(p.x_handle)}` : ""}</div></td>
          <td>${authorHtml(p.author, p.tier)}</td>
          <td class="num muted">${p.day}</td>
          <td class="num">${fmtInt(p.peak_score)}</td>
          <td class="num">${fmtInt(p.peak_comments)}</td>
          <td class="num muted">${fmtDurMin(p.ttl_min)}</td>
          <td class="num">${p.lift != null ? `<span class="sig-pill ${p.lift >= 2 ? "sig-power" : ""}">${p.lift}x</span>` : "—"}</td>
        </tr>`,
      });
    };

    if (state.tab === "top_posts") {
      renderPostTable(topPosts);
    } else if (state.tab === "most_discussed") {
      renderPostTable(mostDiscussed);
    } else if (state.tab === "stickies") {
      renderPostTable(allStickies);
    } else if (state.tab === "top_comments") {
      tb.innerHTML = `<div id="tsList"></div><div id="tsSentinel" class="scroll-sentinel">Loading more…</div>`;
      mountInfiniteList({
        targetEl: tb.querySelector("#tsList"),
        sentinelEl: tb.querySelector("#tsSentinel"),
        statusEl,
        items: allTopCmts,
        pageSize: 35,
        emptyHtml: '<div class="muted">No top comments in this timespan.</div>',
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
    } else if (state.tab === "anomalies") {
      statusEl.textContent = `${spanSilent.length} silent · ${spanFlat.length} flat jumps · ${spanSpikes.length} vote-bombs`;
      tb.innerHTML = `
        <div class="kpi-label" style="margin-bottom:6px">Silent Boosts &amp; Flat-Discussion Jumps (${spanSilent.length + spanFlat.length})</div>
        ${
          spanSilent.length + spanFlat.length
            ? `<div class="table-wrap" style="margin-bottom:14px"><table class="data">
                <thead><tr><th>Post</th><th>User</th><th class="num">Date</th><th class="num">Peak Score</th><th class="num">Cmts</th><th class="num">Flat Jump</th></tr></thead>
                <tbody>${[...spanSilent, ...spanFlat].slice(0, 60).map((p) => `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${p.month}">
                  <td><span class="post-link">${esc(p.title)}</span></td>
                  <td>${authorHtml(p.author, p.tier)}</td>
                  <td class="num muted">${p.day}</td>
                  <td class="num"><span class="sig-pill sig-vote">${fmtInt(p.peak_score)}</span></td>
                  <td class="num">${fmtInt(p.peak_comments)}</td>
                  <td class="num">${p.flat_jump_score ? `+${p.flat_jump_score} (${p.flat_jump_dt_min}m)` : "silent boost"}</td>
                </tr>`).join("")}</tbody>
              </table></div>`
            : `<div class="muted" style="margin-bottom:12px">No post-level vote outliers in this timespan.</div>`
        }
        <div class="kpi-label" style="margin-bottom:6px">Fast Comment Vote-Bombs (${spanSpikes.length})</div>
        ${spanSpikes.slice(0, 30).map((sp) => `<div class="evidence-item">
          <div class="evidence-meta">
            ${authorHtml(sp.author, sp.tier)}
            <span class="sig-pill sig-vote">+${sp.delta_score} pts in ${sp.dt_min}m (${sp.vel_hr}/hr)</span>
            <span class="mono muted">${sp.day}</span>
            <span class="post-link muted" data-post-id="${sp.post_id}" data-post-uuid="${esc(sp.post_uuid || "")}" data-post-month="${sp.month}">on: ${esc(sp.post_title)}</span>
          </div>
          ${sp.snippet ? `<div class="evidence-text">${esc(sp.snippet)}</div>` : ""}
        </div>`).join("") || '<div class="muted">No fast comment vote-bombs in this timespan.</div>'}
      `;
    } else {
      statusEl.textContent = `${allBannedUsers.length} users banned/muzzled · ${allRemovals.length} notable comment removals`;
      const usersHtml = allBannedUsers.length
        ? `<div class="kpi-label" style="margin-bottom:6px;color:var(--rose)">Users Banned / Auto-Muzzled (${allBannedUsers.length})</div>
           <div class="table-wrap" style="margin-bottom:14px"><table class="data">
             <thead><tr><th>User</th><th>Outcome</th><th class="num">Date</th><th class="num">Posts</th><th class="num">Comments</th><th class="num">Removed</th><th class="num">Nuked</th></tr></thead>
             <tbody>
               ${allBannedUsers
                 .slice(0, 80)
                 .map(
                   (u) => `<tr>
                     <td>${authorHtml(u.author, u.tier)}</td>
                     <td><span class="pill state-${esc(u.end_state)}">${esc(u.end_state)}</span></td>
                     <td class="num muted">${u.day}</td>
                     <td class="num">${fmtInt(u.posts)}</td>
                     <td class="num">${fmtInt(u.comments)}</td>
                     <td class="num" style="color:var(--rose)">${fmtInt(u.removed)}</td>
                     <td class="num">${fmtInt(u.nuked)}</td>
                   </tr>`
                 )
                 .join("")}
             </tbody>
           </table></div>`
        : "";
      tb.innerHTML = usersHtml + `<div class="kpi-label" style="margin-bottom:6px">Notable Comment Removals &amp; Nukes (${allRemovals.length})</div><div id="tsRemList"></div><div id="tsRemSent" class="scroll-sentinel">Loading more…</div>`;
      mountInfiniteList({
        targetEl: tb.querySelector("#tsRemList"),
        sentinelEl: tb.querySelector("#tsRemSent"),
        items: allRemovals,
        pageSize: 35,
        emptyHtml: '<div class="muted">No notable comment removals logged in this timespan.</div>',
        renderItem: (r) => `<div class="evidence-item">
          <div class="evidence-meta">
            ${authorHtml(r.author, r.tier)}
            <span class="sig-pill sig-mod">${esc(r.source)}</span>
            <span class="mono muted">${r.day} · score ${r.score}</span>
            <span class="post-link muted" data-post-id="${r.post_id}" data-post-uuid="${esc(r.post_uuid || "")}" data-post-month="${r.month}">on: ${esc(r.post_title)}</span>
          </div>
          ${r.snippet ? `<div class="evidence-text">${esc(r.snippet)}</div>` : `<div class="mono muted" style="font-size:11px">[comment body scrubbed by site upon removal]</div>`}
        </div>`,
      });
    }

    wrap.querySelectorAll("#tsTabBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.tab = b.dataset.tab;
        nav?.syncSubtabs?.();
        renderContent();
      });
    });
  }

  return { render, selectDay, getSubtabs, getActiveSubtab, setSubtab };
}
