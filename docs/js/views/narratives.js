// Narrative & Sentiment Pulse: Weekly Fuzzy-Matched Word & Two-Word Phrase Heatmap

import { authorHtml, esc, fmtInt } from "../api.js";
import { renderChart } from "../charts.js";

const CAT_COLORS = {
  Emerging: "251, 146, 60", // orange
  Stories: "34, 211, 238", // cyan
  "Board Talk": "245, 158, 11", // amber
  "Movement Fights": "167, 139, 250", // violet
  "Out-Groups": "244, 63, 94", // crimson
  "Admin & Deep State": "52, 211, 153", // emerald
  "The Enemy": "251, 113, 133", // rose
  "World & Money": "96, 165, 250", // blue
};
const SURGE_MIN = 2;
const SURGE_MIN_HITS = 25;
const isEmerging = (t) => (t.surge || 0) >= SURGE_MIN && (t.recent_hits || 0) >= SURGE_MIN_HITS;
const surgeHtml = (t) =>
  t.surge == null || !t.recent_hits
    ? `<span class="muted">—</span>`
    : t.surge >= SURGE_MIN
      ? `<b style="color:var(--orange)">${t.surge}×</b>`
      : `<span class="muted">${t.surge}×</span>`;

export function createNarrativesView(ctx, nav) {
  const state = {
    category: "Emerging",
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
    return ["Emerging", ...(terms.some((t) => t.category === "Stories") ? ["Stories"] : []), ...cats, "All"];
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
      category: state.category === "All" ? "Board Talk" : state.category,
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

  function renderTermChart(termObj) {
    if (!termObj) return;
    const nar = getNar();
    const allDays = nar.days || [];
    const activeIdx = allDays.map((d, i) => (ctx.inSpan(d) ? i : -1)).filter((i) => i >= 0);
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
            backgroundColor: `rgba(${rgb}, 0.45)`,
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
    const inCat = (t) =>
      state.category === "All" || (state.category === "Emerging" ? isEmerging(t) : t.category === state.category);
    let filtered = terms.filter(
      (t) => inCat(t) && (!q || t.term.toLowerCase().includes(q) || t.category.toLowerCase().includes(q))
    );
    if (state.category === "Emerging") filtered = filtered.slice().sort((a, b) => (b.surge || 0) - (a.surge || 0));
    // Emerging and Stories are lists of unrelated topics: open the first one rather than a meaningless sum.
    const listCat = state.category === "Emerging" || state.category === "Stories";
    const activeTerm = state.selectedTerm
      ? filtered.find((t) => t.term === state.selectedTerm) || terms.find((t) => t.term === state.selectedTerm)
      : listCat
        ? filtered[0] || null
        : buildCategoryAggregate(filtered, state.category === "All" ? "All Tracked Terms (Sum)" : `${state.category} — Category Sum`);

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Narrative Pulse</h1>
          <div class="view-sub"><b>Emerging</b>: what's surging in the last 14 days vs the 8 weeks before. <b>Stories</b>: specific stories found automatically from bursts in post titles, rebuilt every data update. The rest are tracked themes: the board's own slang, its factional fights, and the groups and figures it fixates on. Counted across all post titles &amp; comments.</div>
        </div>
        <div class="seg-bar" id="narModeBar">
          <button class="seg-btn ${state.mode === "rates" ? "active" : ""}" data-m="rates">Rate per 10k items</button>
          <button class="seg-btn ${state.mode === "counts" ? "active" : ""}" data-m="counts">Raw Mentions</button>
        </div>
      </div>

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
                  <div class="card-sub mono">${fmtInt(activeTerm.total)} total mentions · peak ${esc(activeTerm.peak_day || activeTerm.peak_week)} (${activeTerm.peak_rate} / 10k)${!activeTerm.isAggregate && activeTerm.surge != null ? ` · last 14d ${fmtInt(activeTerm.recent_hits)} mentions, ${activeTerm.surge}× its prior rate` : ""}</div>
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
                <th style="text-align:right;padding-right:8px">Total</th>
                <th style="text-align:right;padding-right:8px" title="Last 14 days vs the 8 weeks before">Surge</th>
                ${nar.week_starts
                  .map((d, i) => (ctx.weekInSpan(d) ? `<th title="${nar.weeks[i]} (${d})">${i % 2 === 0 ? d.slice(5) : ""}</th>` : ""))
                  .join("")}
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
                    <td class="term-name">${esc(t.term)}</td>
                    <td class="num muted" style="padding-right:8px">${fmtInt(t.total)}</td>
                    <td class="num" style="padding-right:8px">${surgeHtml(t)}</td>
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

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
