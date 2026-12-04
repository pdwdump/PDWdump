// Data-Verified Vote Irregularities: Tall Square Organic vs Sticky vs Silent-Boost Comparison Plot + Discerning Vote-Bombs

import { authorHtml, esc, fmtInt, mountInfiniteList } from "../api.js";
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
    const organicRatio = r.organic_median_ratio || 12.7;
    const silent = (r.silent_boosts || []).filter((p) => ctx.inSpan(p.day));
    const flat = (r.flat_jumps || []).filter((p) => ctx.inSpan(p.day));
    const spikes = (r.fast_comment_spikes || []).filter((sp) => ctx.inSpan(sp.day));

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Vote Irregularities (Data-Verified)</h1>
          <div class="view-sub">Filtered to ${ctx.span.from} → ${ctx.span.to}. Compares Silent Boosts directly against normal organic posts and stickies, and filters out routine sticky upvote flow from Fast Comment Spikes.</div>
        </div>
      </div>

      <!-- Asymmetric Dashboard: KPIs + Monthly Timeline left, Tall Square Organic vs Sticky vs Outlier Comparison right -->
      <div class="burners-dash-grid">
        <div class="burners-left-col">
          <div class="grid-3">
            <div class="kpi-tile">
              <div class="kpi-label">Silent Boosts</div>
              <div class="kpi-val" style="color:var(--violet)">${silent.length}</div>
              <div class="kpi-note">≥150 pts w/ ≤3 cmts</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Flat Jumps</div>
              <div class="kpi-val" style="color:var(--amber)">${flat.length}</div>
              <div class="kpi-note">≥+80 pts in ≤90m</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label">Vote-Bombs</div>
              <div class="kpi-val" style="color:var(--rose)">${fmtInt(spikes.length)}</div>
              <div class="kpi-note">sticky-filtered spikes</div>
            </div>
          </div>

          <div class="card" style="flex:1;display:flex;flex-direction:column">
            <div class="card-head">
              <div>
                <div class="card-title">Vote Irregularities Over Time (by Month)</div>
                <div class="card-sub">Monthly counts of Silent Boosts, Flat-Discussion Jumps, and Discerning Comment Spikes</div>
              </div>
            </div>
            <div class="chart-box-sm" style="flex:1;min-height:220px"><canvas id="voteTimelineChart"></canvas></div>
          </div>
        </div>

        <div class="card burners-bubble-card">
          <div class="card-head">
            <div>
              <div class="card-title">Why Silent Boosts Are Abnormal (Pts/Comment vs Peak Score)</div>
              <div class="card-sub">Normal organic posts (green) &amp; stickies (amber) stay near ~${organicRatio} pts/cmt; Silent Boosts (violet) sit in an isolated outlier band 10×–40× higher</div>
            </div>
          </div>
          <div class="burners-bubble-box"><canvas id="voteCompareChart"></canvas></div>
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

    // Chart 1: Monthly distribution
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
        plugins: { legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 10.5 }, boxWidth: 10 } } },
        scales: {
          x: { stacked: true, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y: { stacked: true, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        },
      },
    });

    // Chart 2: Tall Square Comparison — Peak Score (X) vs Score-per-Comment Ratio (Y) for Organic vs Sticky vs Silent Boosts!
    const orgPts = (r.organic_sample || []).map(([sc, cm, rat]) => ({ x: sc, y: rat, cm }));
    const stPts = (r.sticky_sample || []).map(([sc, cm, rat]) => ({ x: sc, y: rat, cm }));
    const sbPts = silent.slice(0, 140).map((p) => ({
      x: p.peak_score,
      y: p.eng_ratio,
      cm: p.peak_comments,
      title: p.title,
      author: p.author,
    }));

    renderChart("voteCompareChart", {
      type: "scatter",
      data: {
        datasets: [
          {
            label: "Normal Organic Posts",
            data: orgPts,
            backgroundColor: "rgba(52, 211, 153, 0.48)",
            borderColor: "#34d399",
            pointRadius: 3.5,
          },
          {
            label: "Normal Stickied Posts",
            data: stPts,
            backgroundColor: "rgba(245, 158, 11, 0.48)",
            borderColor: "#f59e0b",
            pointRadius: 3.5,
          },
          {
            label: "Silent Boost Outliers",
            data: sbPts,
            backgroundColor: "rgba(167, 139, 250, 0.85)",
            borderColor: "#c4b5fd",
            pointRadius: 5,
            pointHoverRadius: 7,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 180 },
        plugins: {
          legend: { labels: { color: "#b5c0d2", font: { family: "'IBM Plex Mono', monospace", size: 11 }, boxWidth: 11 } },
          tooltip: {
            callbacks: {
              label: (c) => {
                const d = c.raw;
                if (d?.title) return `OUTLIER: ${d.x} pts / ${d.cm} cmts (${d.y} pts/cmt) — ${d.author}: ${d.title.slice(0, 45)}`;
                return `${c.dataset.label}: ${d.x} pts / ${d.cm} cmts (${d.y} pts/cmt)`;
              },
            },
          },
        },
        scales: {
          x: { type: "logarithmic", title: { display: true, text: "Peak Post Score (log scale)", color: "#94a3b8", font: { size: 11 } }, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
          y: { type: "logarithmic", title: { display: true, text: "Score / Comment Ratio (log scale — higher = less discussion per upvote)", color: "#94a3b8", font: { size: 11 } }, grid: { color: "rgba(35,45,63,0.5)" }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } },
        },
      },
    });

    const draw = () => {
      const b = el.querySelector("#voteTabBody");
      const statusEl = el.querySelector("#voteStatus");
      if (state.tab === "silent") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead><tr><th>Post</th><th>User</th><th>Sticky</th><th class="num">Date</th><th class="num">Peak Score ↓</th><th class="num">Cmts</th><th>Why It's Irregular</th></tr></thead>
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
              <td><span class="post-link">${esc(p.title)}</span></td>
              <td>${authorHtml(p.author, p.tier)}</td>
              <td>${p.is_stickied ? '<span class="sig-pill sig-power">sticky</span>' : '<span class="muted">no</span>'}</td>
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
          renderItem: (sp) => {
            const mult = sp.vel_mult || (sp.vel_hr / 3.5).toFixed(1);
            const tStr = sp.t1_ms ? new Date(sp.t1_ms).toISOString().slice(11, 16) + " UTC" : "";
            return `<div class="evidence-item">
              <div class="evidence-meta">
                ${authorHtml(sp.author, sp.tier)}
                <span class="sig-pill sig-vote">+${sp.delta_score} pts in ${sp.dt_min}m (${sp.vel_hr}/hr · ${mult}× normal)</span>
                ${sp.is_sticky_post ? '<span class="sig-pill sig-power">sticky (extreme)</span>' : '<span class="sig-pill sig-mod">non-sticky</span>'}
                <span class="mono muted">${sp.score_before} → <b>${sp.score_after} pts</b> · ${sp.day} ${tStr} · ${fmtInt(sp.thread_comments || 0)}-cmt thread</span>
                <span class="post-link muted" data-post-id="${sp.post_id}" data-post-uuid="${esc(sp.post_uuid || "")}" data-post-month="${sp.month}">on: ${esc(sp.post_title)}</span>
              </div>
              ${sp.snippet ? `<div class="evidence-text">${esc(sp.snippet)}</div>` : ""}
            </div>`;
          },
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
