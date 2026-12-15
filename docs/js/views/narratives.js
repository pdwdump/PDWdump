// Narrative Pulse: Emerging (windowed surge), auto-discovered Stories timeline, and tracked-theme heatmaps

import { authorHtml, esc, fmtInt } from "../api.js";
import { renderChart } from "../charts.js";
import { urlBind } from "./_ui.js";

const CAT_COLORS = {
  Emerging: "251, 146, 60", // orange
  Stories: "34, 211, 238", // cyan
  "Community Slang": "245, 158, 11", // amber
  "Factions & Figures": "167, 139, 250", // violet
  "Groups & Identity": "244, 63, 94", // crimson
  "Government & Investigations": "52, 211, 153", // emerald
  "Opposition Figures": "251, 113, 133", // rose
  "World & Economy": "96, 165, 250", // blue
  "Policy & Issues": "250, 204, 21", // yellow
};
const ALL = "All Categories";
const SURGE_MIN = 2;
const BASELINE_DAYS = 56; // the 8 weeks before the window
const WINDOWS = [7, 14, 30];
const minHits = (win) => Math.round(25 * Math.sqrt(win / 14)); // ~18 / 25 / 37
// Emerging = small topics that at least doubled, or big topics with a large, significant rise.
// (Keep in step with _emerging_now() in build.py.)
const isRising = (st, win) =>
  !!st &&
  st.surge != null &&
  ((st.surge >= SURGE_MIN && st.recent >= minHits(win)) || (st.z >= 5 && st.excess >= 30 && st.surge >= 1.25));

export function createNarrativesView(ctx, nav) {
  const state = {
    category: "Emerging",
    win: 14, // Emerging window in days
    endDay: null, // the window's last day (YYYY-MM-DD); null = latest day in the span
    storySort: "peak", // peak | size
    mode: "rates", // rates (per 10k) | counts (raw mentions)
    query: "",
    selectedTerm: null, // null => show Category Aggregate Sum!
  };
  let container = null;

  function getNar() {
    return ctx.manifest.narratives || { weeks: [], week_starts: [], terms: [] };
  }
  function getCategories() {
    const terms = getNar().terms || [];
    const cats = Array.from(new Set(terms.map((t) => t.category))).filter((c) => c !== "Stories");
    return ["Emerging", ...(terms.some((t) => t.category === "Stories") ? ["Stories"] : []), ALL, ...cats];
  }

  function getSubtabs() {
    return getCategories().map((c) => ({ key: c, label: c }));
  }
  function getActiveSubtab() { return state.category; }
  function setSubtab(key) {
    state.category = key;
    state.selectedTerm = null;
    if (container) render(container);
  }

  function buildCategoryAggregate(catTerms, label) {
    const nar = getNar();
    const nW = nar.weeks.length;
    const nD = (nar.days || []).length;
    const counts = Array(nW).fill(0);
    const rates = Array(nW).fill(0);
    const day_counts = Array(nD).fill(0);
    const day_rates = Array(nD).fill(0);
    let total = 0;
    for (const t of catTerms) {
      total += t.total || 0;
      for (let i = 0; i < nW; i++) {
        counts[i] += t.counts[i] || 0;
        rates[i] = Number((rates[i] + (t.rates[i] || 0)).toFixed(1));
      }
      for (let i = 0; i < nD; i++) {
        day_counts[i] += (t.day_counts?.[i]) || 0;
        day_rates[i] = Number((day_rates[i] + ((t.day_rates?.[i]) || 0)).toFixed(1));
      }
    }
    let peakIdx = 0;
    for (let i = 1; i < nD; i++) if (day_rates[i] > day_rates[peakIdx]) peakIdx = i;
    return {
      term: label,
      category: state.category === ALL ? "Community Slang" : state.category,
      isAggregate: true,
      termCount: catTerms.length,
      total,
      counts,
      rates,
      day_counts,
      day_rates,
      peak_week: (nar.days || [])[peakIdx] || "",
      peak_day: (nar.days || [])[peakIdx] || "",
      peak_rate: day_rates[peakIdx] || 0,
    };
  }

  // Window for Emerging/Surge: [start, end] indexes into nar.days, plus the baseline before it.
  function getWindow() {
    const nar = getNar();
    const days = nar.days || [];
    let end = days.length - 1;
    const cap = state.endDay || ctx.span.to;
    while (end > 0 && days[end] > cap) end--;
    end = Math.max(Math.min(end, days.length - 1), Math.min(days.length - 1, state.win + 13));
    const start = Math.max(0, end - state.win + 1);
    const bStart = Math.max(0, start - BASELINE_DAYS);
    return { start, end, bStart, days };
  }

  function computeSurge(terms) {
    const nar = getNar();
    const items = nar.day_items || [];
    const { start, end, bStart } = getWindow();
    let rItems = 0, bItems = 0;
    for (let i = start; i <= end; i++) rItems += items[i] || 0;
    for (let i = bStart; i < start; i++) bItems += items[i] || 0;
    const out = new Map();
    for (const t of terms) {
      const dc = t.day_counts || [];
      let r = 0, b = 0;
      for (let i = start; i <= end; i++) r += dc[i] || 0;
      for (let i = bStart; i < start; i++) b += dc[i] || 0;
      const surge = rItems && bItems ? (r / rItems) / ((b + 1) / bItems) : null;
      // Significance of the rise: excess over the expected count in Poisson standard deviations, so
      // a big topic going 250 -> 880 ranks alongside a small one going 15 -> 175.
      const exp = bItems ? (b * rItems) / bItems : 0;
      const z = (r - exp) / Math.sqrt(exp + 4);
      out.set(t.term, { surge: surge == null ? null : Math.round(surge * 10) / 10, recent: r, z, excess: r - exp });
    }
    return out;
  }

  function surgeHtml(st) {
    if (!st || st.surge == null || !st.recent) return `<span class="muted">—</span>`;
    return st.surge >= SURGE_MIN ? `<b style="color:var(--orange)">${st.surge}×</b>` : `<span class="muted">${st.surge}×</span>`;
  }

  // Daily-resolution story timeline: one row per story, cell brightness = that day's share of the
  // story's own peak, so short bursts and long-running stories read on the same scale.
  function renderStoryTimeline(stories, activeName) {
    const cv = document.getElementById("narStoryTimeline");
    if (!cv) return;
    const nar = getNar();
    const days = nar.days || [];
    const idx = days.map((d, i) => (ctx.inSpan(d) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return;
    const W = Math.max(280, cv.parentElement.clientWidth);
    const compact = W < 540;
    const labelW = compact ? 112 : 170, rowH = compact ? 20 : 15, top = 22;
    const H = top + stories.length * rowH + 4;
    const dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = W + "px"; cv.style.height = H + "px";
    const g = cv.getContext("2d");
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);
    const plotW = W - labelW - 8;
    const cw = plotW / idx.length;
    g.font = "10px 'IBM Plex Mono', monospace";
    g.fillStyle = "#79879e";
    let lastM = "";
    idx.forEach((di, k) => {
      const m = days[di].slice(0, 7);
      if (m !== lastM) {
        lastM = m;
        const x = labelW + k * cw;
        g.fillText(days[di].slice(5, 7) === "01" ? m : days[di].slice(5, 10), x + 2, 12);
        g.fillStyle = "rgba(121,135,158,0.25)";
        g.fillRect(x, 16, 1, H - 16);
        g.fillStyle = "#79879e";
      }
    });
    stories.forEach((t, r) => {
      const y = top + r * rowH;
      const raw = t.day_rates || [];
      // 3-day smoothing so a story reads as a burst rather than scattered single-day mentions
      const dr = raw.map((_, i) => ((raw[i - 1] || 0) + (raw[i] || 0) * 2 + (raw[i + 1] || 0)) / 4);
      let mx = 0;
      for (const di of idx) mx = Math.max(mx, dr[di] || 0);
      const sel = t.term === activeName;
      if (sel) {
        g.fillStyle = "rgba(245,158,11,0.12)";
        g.fillRect(0, y, W, rowH);
      }
      g.fillStyle = sel ? "#f59e0b" : "#cbd5e1";
      g.font = compact ? "10.5px 'IBM Plex Sans', sans-serif" : "11px 'IBM Plex Sans', sans-serif";
      const maxChars = compact ? 15 : 24;
      g.fillText(t.term.length > maxChars ? t.term.slice(0, maxChars - 1) + "…" : t.term, 4, y + Math.round(rowH * 0.72));
      if (!mx) return;
      idx.forEach((di, k) => {
        const v = (dr[di] || 0) / mx;
        if (v < 0.12) return;
        g.fillStyle = `rgba(34, 211, 238, ${(0.1 + 0.9 * v).toFixed(2)})`;
        g.fillRect(labelW + k * cw, y + 2, Math.max(1, cw - 0.3), rowH - 4);
      });
    });
    cv.onmousemove = (e) => {
      const rect = cv.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const r = Math.floor((y - top) / rowH), k = Math.floor((x - labelW) / cw);
      const tip = document.getElementById("narStoryTip");
      if (r < 0 || r >= stories.length || k < 0 || k >= idx.length) { tip.style.display = "none"; return; }
      const t = stories[r], di = idx[k];
      tip.style.display = "block";
      tip.style.left = Math.max(4, Math.min(W - 230, x + 12)) + "px";
      tip.style.top = y + 12 + "px";
      tip.innerHTML = `<b>${esc(t.term)}</b><br>${days[di]}: ${fmtInt((t.day_counts || [])[di] || 0)} mentions<br><span class="muted">peak ${esc(t.peak_day)} · ${fmtInt(t.total)} total</span>`;
    };
    cv.onmouseleave = () => { document.getElementById("narStoryTip").style.display = "none"; };
    cv.onclick = (e) => {
      const rect = cv.getBoundingClientRect();
      const r = Math.floor((e.clientY - rect.top - top) / rowH);
      if (r >= 0 && r < stories.length) { state.selectedTerm = stories[r].term; render(container); }
    };
  }

  function renderTermChart(termObj) {
    if (!termObj) return;
    const nar = getNar();
    const allDays = nar.days || [];
    let activeIdx = allDays.map((d, i) => (ctx.inSpan(d) ? i : -1)).filter((i) => i >= 0);
    let winStart = -1;
    if (state.category === "Emerging") {
      const w = getWindow();
      activeIdx = [];
      for (let i = w.bStart; i <= w.end; i++) activeIdx.push(i);
      winStart = w.start;
    }
    const labels = activeIdx.map((i) => allDays[i].slice(5));
    const dRates = activeIdx.map((i) => (termObj.day_rates || [])[i] || 0);
    const dCounts = activeIdx.map((i) => (termObj.day_counts || [])[i] || 0);
    const rgb = CAT_COLORS[termObj.category] || "245, 158, 11";
    renderChart("narTermChart", {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "Daily Mentions / 10k items",
            data: dRates,
            backgroundColor: activeIdx.map((i) => (winStart >= 0 && i >= winStart ? "rgba(251, 146, 60, 0.85)" : `rgba(${rgb}, 0.45)`)),
            borderColor: `rgb(${rgb})`,
            borderWidth: 1,
            yAxisID: "y",
          },
          {
            type: "line",
            label: "Daily Raw Mentions",
            data: dCounts,
            borderColor: "#e2e8f0",
            tension: 0.2,
            pointRadius: labels.length > 60 ? 0 : 2,
            borderWidth: 1.6,
            yAxisID: "y1",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 180 },
        plugins: {
          legend: {
            labels: {
              color: "#b5c0d2",
              font: { family: "'IBM Plex Mono', monospace", size: 11 },
              boxWidth: 10,
            },
          },
        },
        scales: {
          x: {
            grid: { color: "rgba(35, 45, 63, 0.45)" },
            ticks: { maxTicksLimit: 18, color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
          },
          y: {
            grid: { color: "rgba(35, 45, 63, 0.55)" },
            ticks: { color: `rgb(${rgb})`, font: { family: "'IBM Plex Mono', monospace", size: 10 } },
          },
          y1: {
            position: "right",
            grid: { drawOnChartArea: false },
            ticks: { color: "#cbd5e1", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
          },
        },
      },
    });
  }

  function render(el) {
    container = el;
    const nar = getNar();
    const terms = nar.terms || [];
    const categories = getCategories();
    const q = state.query.trim().toLowerCase();
    const surge = computeSurge(terms);
    const win = getWindow();
    const isEmerging = (t) => {
      const st = surge.get(t.term);
      return isRising(st, state.win);
    };
    const inCat = (t) =>
      state.category === ALL || (state.category === "Emerging" ? isEmerging(t) : t.category === state.category);
    let filtered = terms.filter(
      (t) => inCat(t) && (!q || t.term.toLowerCase().includes(q) || t.category.toLowerCase().includes(q))
    );
    if (state.category === "Emerging") filtered = filtered.slice().sort((a, b) => surge.get(b.term).z - surge.get(a.term).z);
    if (state.category === "Stories")
      filtered = filtered.slice().sort((a, b) =>
        state.storySort === "size" ? b.total - a.total : (a.peak_day < b.peak_day ? 1 : a.peak_day > b.peak_day ? -1 : 0)
      );
    const winLbl = `${win.days[win.start] || ""} → ${win.days[win.end] || ""}`;
    // Emerging and Stories are lists of unrelated topics: open the first one rather than a meaningless sum.
    const listCat = state.category === "Emerging" || state.category === "Stories";
    const keepSel = state.selectedTerm && (state.category !== "Emerging" || filtered.some((t) => t.term === state.selectedTerm));
    const activeTerm = keepSel
      ? filtered.find((t) => t.term === state.selectedTerm) || terms.find((t) => t.term === state.selectedTerm)
      : listCat
        ? filtered[0] || null
        : buildCategoryAggregate(filtered, state.category === ALL ? "All Tracked Terms (Sum)" : `${state.category} — Category Sum`);
    const activeSurge = activeTerm && !activeTerm.isAggregate ? surge.get(activeTerm.term) : null;

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Narrative Pulse</h1>
          <div class="view-sub"><b>Emerging</b>: topics and stories rising in the chosen window against the 8 weeks before it; step back through time with ◀ ▶. <b>Stories</b>: specific stories found automatically from bursts in post titles, rebuilt every data update. The rest are tracked themes. Counted across all post titles &amp; comments.</div>
        </div>
        <div class="seg-bar" id="narModeBar">
          <button class="seg-btn ${state.mode === "rates" ? "active" : ""}" data-m="rates">Rate per 10k items</button>
          <button class="seg-btn ${state.mode === "counts" ? "active" : ""}" data-m="counts">Raw Mentions</button>
        </div>
      </div>

      ${
        state.category === "Emerging"
          ? `<div class="card" style="margin-bottom:14px">
              <div class="card-head" style="flex-wrap:wrap;gap:10px">
                <div>
                  <div class="card-title">Emerging ${state.win} days: ${esc(winLbl)}</div>
                  <div class="card-sub">${filtered.length} topics rising against the prior 8 weeks: small ones that at least doubled (min ${minHits(state.win)} mentions), or big ones with a large, statistically clear rise. Ranked by how unusual the rise is; × is the rate vs before. Orange bars in the chart are the window.</div>
                </div>
                <div style="display:flex;gap:8px;align-items:center">
                  <button class="btn btn-sm" id="narWinPrev" ${win.start - state.win < 14 ? "disabled" : ""}>◀ ${state.win}d earlier</button>
                  <button class="btn btn-sm" id="narWinNext" ${state.endDay == null ? "disabled" : ""}>${state.win}d later ▶</button>
                  <button class="btn btn-sm" id="narWinLatest" ${state.endDay == null ? "disabled" : ""}>Latest</button>
                  <div class="seg-bar" id="narWinBar">
                    ${WINDOWS.map((w) => `<button class="seg-btn ${state.win === w ? "active" : ""}" data-w="${w}">${w}d</button>`).join("")}
                  </div>
                </div>
              </div>
              ${
                filtered.length
                  ? `<div class="emerg-grid">
                      ${filtered
                        .map((t, i) => {
                          const st = surge.get(t.term);
                          const sel = activeTerm && activeTerm.term === t.term;
                          return `<button class="emerg-item ${sel ? "selected" : ""}" data-term="${esc(t.term)}">
                            <span class="emerg-rank mono">${i + 1}</span>
                            <span class="emerg-name">${esc(t.term)}<span class="emerg-cat">${esc(t.category)}</span></span>
                            <span class="emerg-surge mono">${st.surge}×</span>
                            <span class="emerg-n mono" title="mentions in the window">${fmtInt(st.recent)}</span>
                          </button>`;
                        })
                        .join("")}
                    </div>`
                  : `<div class="muted" style="padding:6px 2px">Nothing surged in this window.</div>`
              }
            </div>`
          : ""
      }
      ${
        state.category === "Stories"
          ? `<div class="card" style="margin-bottom:14px">
              <div class="card-head">
                <div>
                  <div class="card-title">Story Timeline</div>
                  <div class="card-sub">${filtered.length} stories found automatically, one row each, by day. Brightness is each day's share of that story's own peak (3-day smoothed; days under 12% of peak hidden). Click a row to open it.</div>
                </div>
                <div class="seg-bar" id="narStorySort">
                  <button class="seg-btn ${state.storySort === "peak" ? "active" : ""}" data-s="peak">Newest first</button>
                  <button class="seg-btn ${state.storySort === "size" ? "active" : ""}" data-s="size">Biggest first</button>
                </div>
              </div>
              <div style="position:relative"><canvas id="narStoryTimeline" style="cursor:pointer"></canvas><div id="narStoryTip" class="nar-tip"></div></div>
            </div>`
          : ""
      }

      <!-- Selected Term or Category Aggregate Sum Chart -->
      ${
        activeTerm
          ? `<div class="card" style="margin-bottom:14px">
              <div class="card-head">
                <div>
                  <div class="card-title">
                    ${esc(activeTerm.term)}
                    ${activeTerm.isAggregate ? `<span class="sig-pill sig-power" style="margin-left:6px">Category Sum · ${activeTerm.termCount} terms</span>` : `<span class="pill pill-regular" style="margin-left:6px">${esc(activeTerm.category)}</span>`}
                  </div>
                  <div class="card-sub mono">${fmtInt(activeTerm.total)} total mentions · peak ${esc(activeTerm.peak_day || activeTerm.peak_week)} (${activeTerm.peak_rate} / 10k)${activeSurge && activeSurge.surge != null ? ` · ${esc(winLbl)}: ${fmtInt(activeSurge.recent)} mentions, ${activeSurge.surge}× its prior rate` : ""}</div>
                  ${activeTerm.matches ? `<div class="card-sub">Matches: ${activeTerm.matches.map((m) => `<code>${esc(m)}</code>`).join(" ")}</div>` : ""}
                </div>
                <div style="display:flex;align-items:center;gap:8px">
                  ${!activeTerm.isAggregate ? `<button class="btn btn-sm" id="narBackToSum">← Category Sum</button>` : ""}
                  <span class="mono muted" style="font-size:11px">Click any row below to isolate a term</span>
                </div>
              </div>
              <div class="chart-box-sm"><canvas id="narTermChart"></canvas></div>
              ${
                !activeTerm.isAggregate && activeTerm.headlines && activeTerm.headlines.length
                  ? `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
                      <div class="kpi-label" style="margin-bottom:6px">Top Headlines</div>
                      <table class="data"><tbody>
                        ${activeTerm.headlines
                          .map(
                            (h) => `<tr class="clickable" data-post-id="${h.id}" data-post-uuid="${esc(h.uuid)}" data-post-month="${esc(h.month)}">
                              <td class="mono muted" style="white-space:nowrap">${esc(h.day)}</td>
                              <td>${esc(h.title)}</td>
                              <td>${authorHtml(h.author, h.tier)}</td>
                              <td class="num mono">${fmtInt(h.score)}</td>
                            </tr>`
                          )
                          .join("")}
                      </tbody></table>
                    </div>`
                  : ""
              }
              ${
                !activeTerm.isAggregate && activeTerm.top_users && activeTerm.top_users.length
                  ? `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
                      <div class="kpi-label" style="margin-bottom:6px">Top Voices Mentioning "${esc(activeTerm.term)}" (with % of their own posts/comments)</div>
                      <div style="display:flex;flex-wrap:wrap;gap:6px">
                        ${activeTerm.top_users
                          .map(
                            (u) => `<span class="reason-chip">
                              ${authorHtml(u.author, u.tier)}
                              <span class="mono muted" style="margin-left:4px">${fmtInt(u.hits)}× (${u.pct >= 15 ? `<b style="color:var(--orange)">${u.pct}%</b>` : u.pct + "%"})</span>
                            </span>`
                          )
                          .join("")}
                      </div>
                    </div>`
                  : ""
              }
            </div>`
          : ""
      }

      <!-- Weekly Heatmap Matrix -->
      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="narCatBar">
            ${categories
              .map((c) => `<button class="seg-btn ${c === state.category ? "active" : ""}" data-c="${esc(c)}">${esc(c)}</button>`)
              .join("")}
          </div>
          <input id="narSearch" class="input" type="search" placeholder="Filter ${terms.length} terms…" value="${esc(state.query)}" />
        </div>

        <div class="nar-hm-wrap">
          <table class="nar-hm">
            <thead>
              <tr>
                <th class="term-col">Term / Phrase</th>
                <th class="nar-num-col">Total</th>
                <th class="nar-num-col" title="${esc(winLbl)} vs the 8 weeks before">Surge</th>
                <th class="nar-num-col" title="Comments per 100 post points on matching posts (higher = more debate / flame-war)">C/100p</th>
                ${(() => {
                  const activeWks = nar.week_starts
                    .map((d, i) => ({ d, i, wk: nar.weeks[i] }))
                    .filter((x) => ctx.weekInSpan(x.d));
                  let prevMo = "";
                  const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                  return activeWks
                    .map((x, idx) => {
                      const mo = x.d.slice(0, 7);
                      const isNewMo = mo !== prevMo;
                      prevMo = mo;
                      const isLast = idx === activeWks.length - 1;
                      const lbl = isNewMo
                        ? MO[Number(x.d.slice(5, 7)) - 1]
                        : isLast && activeWks.length > 4
                        ? x.d.slice(5)
                        : "";
                      return `<th class="nar-wk-th" title="${x.wk} (${x.d})">${lbl ? `<span class="nar-wk-lbl${isLast && !isNewMo ? " last" : ""}">${lbl}</span>` : ""}</th>`;
                    })
                    .join("");
                })()}
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map((t) => {
                  const rateVals = t.rates;
                  const activeIndices = nar.week_starts
                    .map((d, i) => (ctx.weekInSpan(d) ? i : -1))
                    .filter((i) => i >= 0);
                  const rowRates = activeIndices.map((i) => rateVals[i]);
                  const minR = rowRates.length ? Math.min(...rowRates) : 0;
                  const maxR = rowRates.length ? Math.max(...rowRates) : 0.1;
                  const spanR = Math.max(0.001, maxR - minR);
                  const rgb = CAT_COLORS[t.category] || "245, 158, 11";
                  const isSel = activeTerm && activeTerm.term === t.term;
                  return `<tr class="nar-row ${isSel ? "selected" : ""}" data-term="${esc(t.term)}">
                    <td class="term-name" title="${esc(t.term)}">${esc(t.term)}</td>
                    <td class="num muted nar-num-cell">${fmtInt(t.total)}</td>
                    <td class="num nar-num-cell">${surgeHtml(surge.get(t.term))}</td>
                    <td class="num nar-num-cell">${t.cmts_per_100pts != null ? (t.cmts_per_100pts >= 22 ? `<span style="color:var(--rose)">${t.cmts_per_100pts}</span>` : `<span class="muted">${t.cmts_per_100pts}</span>`) : '<span class="muted">—</span>'}</td>
                    ${activeIndices
                      .map((i) => {
                        const r = rateVals[i];
                        const norm = maxR === 0 ? 0 : (r - minR) / spanR;
                        const alpha = maxR === 0 ? 0.04 : 0.06 + 0.88 * norm;
                        const tip = `${t.term} | ${nar.weeks[i]} (${nar.week_starts[i]}): ${fmtInt(t.counts[i])} mentions (${r} / 10k items · row range ${minR}–${maxR})`;
                        const showLbl = norm >= 0.88 && r > 0;
                        return `<td class="nar-cell" style="background:rgba(${rgb}, ${alpha.toFixed(2)});${norm >= 0.85 ? "color:#0a0e17;font-weight:600" : ""}" title="${esc(tip)}">${showLbl ? (state.mode === "rates" ? Math.round(r) : fmtInt(t.counts[i])) : ""}</td>`;
                      })
                      .join("")}
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    renderTermChart(activeTerm);
    if (state.category === "Stories") renderStoryTimeline(filtered, activeTerm?.term);

    const stepWin = (dir) => {
      const w = getWindow();
      let end = w.end + dir * state.win;
      const saved = state.endDay;
      state.endDay = null;
      const latest = getWindow().end;
      state.endDay = saved;
      state.endDay = end >= latest ? null : w.days[Math.max(state.win + 13, end)];
      render(el);
    };
    el.querySelector("#narWinPrev")?.addEventListener("click", () => stepWin(-1));
    el.querySelector("#narWinNext")?.addEventListener("click", () => stepWin(1));
    el.querySelector("#narWinLatest")?.addEventListener("click", () => { state.endDay = null; state.selectedTerm = null; render(el); });
    el.querySelectorAll("#narWinBar .seg-btn").forEach((b) =>
      b.addEventListener("click", () => { state.win = Number(b.dataset.w); state.selectedTerm = null; render(el); })
    );
    el.querySelectorAll(".emerg-item[data-term]").forEach((b) =>
      b.addEventListener("click", () => { state.selectedTerm = b.dataset.term; render(el); })
    );
    el.querySelectorAll("#narStorySort .seg-btn").forEach((b) =>
      b.addEventListener("click", () => { state.storySort = b.dataset.s; render(el); })
    );

    el.querySelectorAll("#narCatBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.category = b.dataset.c;
        state.selectedTerm = null; // show Category Aggregate Sum!
        nav?.syncSubtabs?.();
        render(el);
      });
    });
    const backBtn = el.querySelector("#narBackToSum");
    if (backBtn) {
      backBtn.addEventListener("click", () => {
        state.selectedTerm = null;
        render(el);
      });
    }
    el.querySelector("#narSearch").addEventListener("input", (e) => {
      state.query = e.target.value;
      render(el);
      const inp = el.querySelector("#narSearch");
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });
    el.querySelectorAll("#narModeBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.mode = b.dataset.m;
        render(el);
      });
    });
    el.querySelectorAll("tr.nar-row").forEach((tr) => {
      tr.addEventListener("click", () => {
        state.selectedTerm = tr.dataset.term;
        render(el);
      });
    });
  }

  const urlState = urlBind(state, { win: "n", endDay: "s", storySort: "s", mode: "s", query: "s", selectedTerm: "s" });
  return { render, getUrlState: urlState.getUrlState, setUrlState: urlState.setUrlState, getSubtabs, getActiveSubtab, setSubtab };
}
