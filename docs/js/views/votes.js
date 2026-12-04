// Data-Verified Vote Irregularities: Visual Outlier Plots + Explicit Anomaly Explanations + Endless Scroll

import { authorHtml, esc, fmtInt, mountInfiniteList, sparklineCurveSvg } from "../api.js";
import { renderChart } from "../charts.js";

export function createVotesView(ctx, nav) {
  const state = {
    tab: "silent", // silent | flat | comments
  };
  let container = null;
  function getSubtabs() {
    return [
      { key: "silent", label: "Silent Boosts" },
      { key: "flat", label: "Flat-Discussion Jumps" },
      { key: "comments", label: "Fast Comment Spikes" },
    ];
  }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) { state.tab = key; if (container) render(container); }

  function render(el) {
    container = el;
    const r = ctx.manifest.radar;
    const organicRatio = r.organic_median_ratio || 9.5;
    const silent = (r.silent_boosts || []).filter((p) => ctx.inSpan(p.day));
    const flat = (r.flat_jumps || []).filter((p) => ctx.inSpan(p.day));
    const spikes = (r.fast_comment_spikes || []).filter((sp) => ctx.inSpan(sp.day));

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Vote Irregularities (Data-Verified)</h1>
          <div class="view-sub">Filtered to ${ctx.span.from} → ${ctx.span.to}. Organic regular posts average <b>${organicRatio} pts/comment</b>; outliers below score 15×–50× above that curve or jump +80 pts with near-zero discussion.</div>
        </div>
      </div>

      <div class="grid-3" style="margin-bottom:14px">
        <div class="kpi-tile">
          <div class="kpi-label">Silent Boosts</div>
          <div class="kpi-val" style="color:var(--violet)">${silent.length}</div>
          <div class="kpi-note">≥150 pts with ≤3 comments (vs ${organicRatio} pts/cmt baseline)</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Flat-Discussion Jumps</div>
          <div class="kpi-val" style="color:var(--amber)">${flat.length}</div>
          <div class="kpi-note">unstickied ≥+80 pts in ≤90m w/ ≤3 new cmts</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Fast Comment Vote-Bombs</div>
          <div class="kpi-val" style="color:var(--rose)">${fmtInt(spikes.length)}</div>
          <div class="kpi-note">≥+30 pts inside one ≤75m crawl cycle</div>
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:14px">
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Vote Irregularities Over Time (by Month)</div>
              <div class="card-sub">Silent boosts, flat-discussion jumps, and fast comment vote-bombs across selected span</div>
            </div>
          </div>
          <div class="chart-box-sm"><canvas id="voteTimelineChart"></canvas></div>
        </div>
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Why Silent Boosts Are Abnormal (Score vs Comments)</div>
              <div class="card-sub">Each violet dot is a Silent Boost post vs the dashed organic baseline (~${organicRatio} pts/comment)</div>
            </div>
          </div>
          <div class="chart-box-sm"><canvas id="voteScatterChart"></canvas></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="voteTabBar">
            <button class="seg-btn ${state.tab === "silent" ? "active" : ""}" data-t="silent">Silent Boosts (${silent.length})</button>
            <button class="seg-btn ${state.tab === "flat" ? "active" : ""}" data-t="flat">Flat-Discussion Jumps (${flat.length})</button>
            <button class="seg-btn ${state.tab === "comments" ? "active" : ""}" data-t="comments">Fast Comment Vote-Bombs (${spikes.length})</button>
          </div>
          <div id="voteStatus" class="mono muted" style="font-size:11.5px"></div>
        </div>
        <div id="voteTabBody"></div>
      </div>
    `;

    // Chart 1: Monthly distribution of the 3 irregularity classes
    const months = (ctx.manifest.months || []).filter((m) => m >= ctx.span.from.slice(0, 7) && m <= ctx.span.to.slice(0, 7));
    const countByM = (arr) => months.map((m) => arr.filter((x) => x.month === m).length);
    renderChart("voteTimelineChart", {
      type: "bar",
      data: {
        labels: months,
        datasets: [
          { label: "Silent Boosts", data: countByM(silent), backgroundColor: "rgba(167, 139, 250, 0.78)", stack: "v" },
          { label: "Flat-Discussion Jumps", data: countByM(flat), backgroundColor: "rgba(245, 158, 11, 0.78)", stack: "v" },
          { label: "Fast Comment Spikes", data: countByM(spikes), backgroundColor: "rgba(251, 113, 133, 0.75)", stack: "v" },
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
        },
      },
    });

    // Chart 2: Score vs Comments scatter (illustrating how far off the organic baseline Silent Boosts sit)
    const scatterPts = silent.slice(0, 120).map((p) => ({
      x: p.peak_comments,
      y: p.peak_score,
      title: p.title,
      author: p.author,
    }));
    const baselinePts = [0, 1, 2, 3, 4].map((c) => ({ x: c, y: Math.round(Math.max(1, c) * organicRatio) }));
    renderChart("voteScatterChart", {
      type: "scatter",
      data: {
        datasets: [
          {
            label: "Silent Boost Outliers",
            data: scatterPts,
            backgroundColor: "rgba(167, 139, 250, 0.72)",
            borderColor: "#c4b5fd",
            pointRadius: 4.5,
            pointHoverRadius: 6.5,
          },
          {
            type: "line",
            label: `Organic Baseline (~${organicRatio} pts/cmt)`,
            data: baselinePts,
            borderColor: "#34d399",
            borderDash: [5, 4],
            pointRadius: 0,
            borderWidth: 2,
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
                if (d?.title) return `${d.y} pts / ${d.x} cmts — ${d.author}: ${d.title.slice(0, 50)}`;
                return `Organic expected: ~${d.y} pts for ${d.x} cmts`;
              },
            },
          },
        },
        scales: {
          x: { title: { display: true, text: "Total Comments", color: "#79879e", font: { size: 10 } }, min: -0.3, max: 3.5, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { stepSize: 1, color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y: { title: { display: true, text: "Peak Post Score", color: "#79879e", font: { size: 10 } }, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        },
      },
    });

    const draw = () => {
      const b = el.querySelector("#voteTabBody");
      const statusEl = el.querySelector("#voteStatus");
      if (state.tab === "silent") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead><tr><th>Post</th><th>User</th><th class="num">Date</th><th class="num">Peak Score ↓</th><th class="num">Cmts</th><th>Why It's Irregular</th></tr></thead>
          <tbody id="voteTbody"></tbody>
        </table></div><div id="voteSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#voteTbody"),
          sentinelEl: b.querySelector("#voteSentinel"),
          statusEl,
          items: silent,
          pageSize: 40,
          renderItem: (p) => {
            const mult = (p.eng_ratio / organicRatio).toFixed(1);
            return `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${p.month}">
              <td><span class="post-link">${esc(p.title)}</span> ${p.is_stickied ? '<span class="sig-pill sig-power">sticky</span>' : ""}</td>
              <td>${authorHtml(p.author, p.tier)}</td>
              <td class="num muted">${p.day}</td>
              <td class="num"><span class="sig-pill sig-vote">${fmtInt(p.peak_score)}</span></td>
              <td class="num">${fmtInt(p.peak_comments)}</td>
              <td class="mono" style="font-size:11px"><span style="color:var(--violet)">${mult}× organic</span> <span class="muted">(${p.eng_ratio} pts/cmt vs ${organicRatio} norm)</span></td>
            </tr>`;
          },
        });
      } else if (state.tab === "flat") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead><tr><th>Post</th><th>User</th><th class="num">Date</th><th class="num">Score Jump ↓</th><th class="num">Peak</th><th>Why It's Irregular</th></tr></thead>
          <tbody id="voteTbody"></tbody>
        </table></div><div id="voteSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#voteTbody"),
          sentinelEl: b.querySelector("#voteSentinel"),
          statusEl,
          items: flat,
          pageSize: 40,
          renderItem: (p) => {
            const vel = p.flat_jump_dt_min > 0 ? Math.round((p.flat_jump_score * 60) / p.flat_jump_dt_min) : p.flat_jump_score;
            return `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${p.month}">
              <td><span class="post-link">${esc(p.title)}</span></td>
              <td>${authorHtml(p.author, p.tier)}</td>
              <td class="num muted">${p.day}</td>
              <td class="num"><span class="sig-pill sig-vote">+${fmtInt(p.flat_jump_score)}</span></td>
              <td class="num">${fmtInt(p.peak_score)}</td>
              <td class="mono" style="font-size:11px"><span style="color:var(--amber)">+${vel} pts/hr</span> <span class="muted">in ${p.flat_jump_dt_min}m with only +${p.flat_jump_cmts} new cmts (unstickied)</span></td>
            </tr>`;
          },
        });
      } else {
        b.innerHTML = `<div id="voteSpikesList"></div><div id="voteSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#voteSpikesList"),
          sentinelEl: b.querySelector("#voteSentinel"),
          statusEl,
          items: spikes,
          pageSize: 35,
          renderItem: (sp) => `<div class="evidence-item">
            <div class="spike-card-row">
              <div class="spike-card-main">
                <div class="evidence-meta">
                  ${authorHtml(sp.author, sp.tier)}
                  <span class="sig-pill sig-vote">+${sp.delta_score} pts in ${sp.dt_min}m (${sp.vel_hr} pts/hr)</span>
                  <span class="mono muted">jumped ${sp.score_before} → ${sp.score_after} · ${sp.day}</span>
                  <span class="post-link muted" data-post-id="${sp.post_id}" data-post-uuid="${esc(sp.post_uuid || "")}" data-post-month="${sp.month}">on: ${esc(sp.post_title)}</span>
                </div>
                ${sp.snippet ? `<div class="evidence-text">${esc(sp.snippet)}</div>` : ""}
              </div>
              ${sparklineCurveSvg(sp.curve, sp.score_before, sp.score_after, sp.dt_min)}
            </div>
          </div>`,
        });
      }
    };

    el.querySelectorAll("#voteTabBar .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tab = btn.dataset.t;
        el.querySelectorAll("#voteTabBar .seg-btn").forEach((x) => x.classList.toggle("active", x === btn));
        nav?.syncSubtabs?.();
        draw();
      });
    });

    draw();
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
