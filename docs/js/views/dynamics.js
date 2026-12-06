// Threads & Scores: score-by-age curves per content type, thread lifespans, early-comment advantage, and thread shape.

import { fmtInt } from "../api.js";
import { chartOpts, renderChart } from "../charts.js";
import { bindSeg, callout, header, kpi, segBar, subtabbed } from "./_ui.js";

const TABS = [
  { key: "curves", label: "Score by Age" },
  { key: "lifespan", label: "Thread Lifespan" },
  { key: "early", label: "Early-Comment Advantage" },
  { key: "shape", label: "Thread Shape" },
];

const TYPES = [
  ["sticky", "Stickied posts", "#f59e0b"],
  ["Image / Meme Host", "Images & memes", "#e879f9"],
  ["X (Twitter)", "X / Twitter", "#22d3ee"],
  ["News & Blogs", "News & blogs", "#34d399"],
  ["Self / Text", "Text posts", "#b5c0d2"],
  ["Video Platforms", "Video", "#fb923c"],
];

const TYPE_LBL = { all: "All threads", sticky: "Stickied posts" };

export function createDynamicsView(ctx, nav) {
  const st = subtabbed(TABS, "curves");

  function render(el) {
    st.state.container = el;
    st.state.render = render;
    const D = ctx.insights.dynamics;
    const tab = st.state.tab;
    const all = (k) => D[k].all || {};
    el.innerHTML = `
      ${header(
        "Threads &amp; Scores",
        "How posts gain votes and how conversations unfold. Score curves are medians across thousands of hourly snapshots; comment timing uses exact timestamps."
      )}
      <div class="grid-4" style="margin-bottom:14px">
        ${kpi("First comment", `${all("ttfc_min").med?.toFixed(1) ?? "—"} min`, "median time after posting")}
        ${kpi("Half of comments by", `${all("t50_h").med?.toFixed(1) ?? "—"} h`, "median, threads with 10+ comments")}
        ${kpi("90% of comments by", `${all("t90_h").med?.toFixed(1) ?? "—"} h`, "the thread is effectively over")}
        ${kpi("Half the final score by", `${(D.score_frac.find((x) => x.med_pct >= 50) || {}).h ?? "—"} h`, "median, non-sticky posts ≥50 pts")}
      </div>
      <div class="card"><div class="card-head">${segBar("dyTabs", TABS, tab)}</div><div id="dyBody"></div></div>
    `;
    bindSeg(el, "dyTabs", (k) => {
      st.setSubtab(k);
      nav?.syncSubtabs?.();
    });
    const body = el.querySelector("#dyBody");
    if (tab === "curves") renderCurves(body, D);
    else if (tab === "lifespan") renderLifespan(body, D);
    else if (tab === "early") renderEarly(body, D);
    else renderShape(body, D);
  }

  function renderCurves(body, D) {
    body.innerHTML = `
      <div class="grid-2">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Median score by post age and content type (non-stickied unless noted; log scale)</div>
          <div class="chart-box"><canvas id="dyCurveChart"></canvas></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Share of a post's final score reached by each age (median)</div>
          <div class="chart-box"><canvas id="dyFracChart"></canvas></div>
        </div>
      </div>
      <div class="muted" style="font-size:11.5px;margin-top:8px">Posts are first seen ~30 min after creation and re-sampled hourly, so the 1h point is approximate. Most posts stop being tracked after ~24h.</div>
      <div class="kpi-label" style="margin:14px 0 6px">Median score (and top 10%) at each age, by content type</div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Type</th><th class="num">Posts</th>${D.ages.map((h) => `<th class="num">${h}h</th>`).join("")}</tr></thead>
        <tbody>${TYPES.filter(([k]) => D.score_curves[k]?.length)
          .map(([k, lbl, col]) => {
            const m = Object.fromEntries(D.score_curves[k].map((c) => [c.h, c]));
            const n = Math.max(...D.score_curves[k].map((c) => c.n));
            return `<tr><td><span style="color:${col}">●</span> ${lbl}</td><td class="num">${fmtInt(n)}</td>${D.ages
              .map((h) => (m[h] ? `<td class="num">${fmtInt(m[h].med)}<div class="mono muted" style="font-size:10.5px">${fmtInt(m[h].p90)}</div></td>` : `<td class="num muted">—</td>`))
              .join("")}</tr>`;
          })
          .join("")}
          <tr><td class="muted">% of final score reached</td><td></td>${D.ages
            .map((h) => {
              const f = D.score_frac.find((x) => x.h === h);
              return `<td class="num muted">${f ? f.med_pct + "%" : "—"}</td>`;
            })
            .join("")}</tr>
        </tbody>
      </table></div>
      <div class="muted" style="font-size:11.5px;margin-top:6px">Each cell: median score, with the 90th percentile underneath.</div>
    `;
    const o = chartOpts();
    o.scales.y.type = "logarithmic";
    renderChart("dyCurveChart", {
      type: "line",
      data: {
        labels: D.ages.map((h) => `${h}h`),
        datasets: TYPES.filter(([k]) => D.score_curves[k]?.length).map(([k, lbl, col]) => {
          const m = Object.fromEntries(D.score_curves[k].map((c) => [c.h, c.med]));
          return { label: lbl, data: D.ages.map((h) => m[h] ?? null), borderColor: col, backgroundColor: col, tension: 0.25, pointRadius: 2 };
        }),
      },
      options: o,
    });
    const o2 = chartOpts();
    o2.plugins.legend.display = false;
    o2.scales.y.max = 100;
    o2.scales.y.ticks.callback = (v) => `${v}%`;
    renderChart("dyFracChart", {
      type: "line",
      data: {
        labels: D.score_frac.map((x) => `${x.h}h`),
        datasets: [{ label: "% of final score", data: D.score_frac.map((x) => x.med_pct), borderColor: "#34d399", backgroundColor: "rgba(52,211,153,.12)", fill: true, tension: 0.25 }],
      },
      options: o2,
    });
  }

  function renderLifespan(body, D) {
    const rows = TYPES.filter(([k]) => D.t50_h[k]);
    body.innerHTML = `
      <div class="kpi-label" style="margin-bottom:6px">When comments arrive, by content type (threads with 10+ comments; medians)</div>
      <div class="chart-box-sm" style="margin-bottom:12px"><canvas id="dyLifeChart"></canvas></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Type</th><th class="num">Threads</th><th class="num">First comment</th><th class="num">50% of comments</th><th class="num">90% of comments</th><th class="num">90% (slowest quarter)</th></tr></thead>
        <tbody>${rows
          .map(
            ([k, lbl]) => `<tr><td>${lbl}</td><td class="num">${fmtInt(D.t50_h[k].n)}</td><td class="num">${D.ttfc_min[k]?.med?.toFixed(1) ?? "—"} min</td><td class="num">${D.t50_h[k].med.toFixed(1)} h</td><td class="num">${D.t90_h[k].med.toFixed(1)} h</td><td class="num">${D.t90_h[k].p75.toFixed(1)} h</td></tr>`
          )
          .join("")}</tbody>
      </table></div>
    `;
    const o = chartOpts();
    o.indexAxis = "y";
    o.scales.x.title = { display: true, text: "hours after posting", color: "#79879e" };
    renderChart("dyLifeChart", {
      type: "bar",
      data: {
        labels: rows.map(([, lbl]) => lbl),
        datasets: [
          { label: "50% of comments", data: rows.map(([k]) => D.t50_h[k].med), backgroundColor: "rgba(34,211,238,.7)" },
          { label: "90% of comments", data: rows.map(([k]) => D.t90_h[k].med), backgroundColor: "rgba(34,211,238,.3)" },
        ],
      },
      options: o,
    });
  }

  function renderEarly(body, D) {
    const e = D.early_advantage;
    const head = e.slice(0, 3);
    const first = head.reduce((s, x) => s + x.mean * x.n, 0) / Math.max(1, head.reduce((s, x) => s + x.n, 0));
    const last = e[e.length - 1]?.mean || 1;
    body.innerHTML = `
      ${callout(
        `Top-level comments ranked by arrival order within their thread. The first ten comments average <b>${first.toFixed(2)}</b> points; comments arriving after the 25th average <b>${last.toFixed(2)}</b> (${(first / Math.max(0.01, last)).toFixed(1)}×). Arriving early pays, which is the motive behind /new sniping (see <span class="link-go" data-go="bots:snipers">Bots &amp; Shills → /new Snipers</span>).`
      )}
      <div class="chart-box-sm"><canvas id="dyEarlyChart"></canvas></div>
      <div class="muted" style="font-size:11.5px;margin-top:8px">Final comment scores; removed and deleted comments excluded. Medians are ${e.map((x) => x.med).join(" / ")} (scores are small integers, so the mean shows the gradient better).</div>
      <div class="table-wrap" style="margin-top:12px"><table class="data">
        <thead><tr><th>Arrival position</th><th class="num">Comments</th><th class="num">Mean score</th><th class="num">Median</th><th class="num">vs #26+</th></tr></thead>
        <tbody>${e
          .map((x) => `<tr><td>#${x.rank}</td><td class="num">${fmtInt(x.n)}</td><td class="num"><b>${x.mean.toFixed(2)}</b></td><td class="num">${x.med}</td><td class="num" style="color:var(--amber)">${(x.mean / Math.max(0.01, last)).toFixed(2)}×</td></tr>`)
          .join("")}</tbody>
      </table></div>
      <div class="kpi-label" style="margin:14px 0 6px">How fast the first comment arrives, by content type</div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Type</th><th class="num">Threads</th><th class="num">Median</th><th class="num">Slowest quarter</th></tr></thead>
        <tbody>${Object.entries(D.ttfc_min)
          .sort((a, b) => a[1].med - b[1].med)
          .map(([k, v]) => `<tr><td>${TYPE_LBL[k] || k}</td><td class="num">${fmtInt(v.n)}</td><td class="num"><b>${v.med.toFixed(1)} min</b></td><td class="num">${v.p75.toFixed(1)} min</td></tr>`)
          .join("")}</tbody>
      </table></div>
    `;
    const o = chartOpts();
    o.plugins.legend.display = false;
    o.plugins.tooltip.callbacks = { afterLabel: (c) => `${fmtInt(e[c.dataIndex].n)} comments · median ${e[c.dataIndex].med}` };
    renderChart("dyEarlyChart", {
      type: "bar",
      data: { labels: e.map((x) => `#${x.rank}`), datasets: [{ label: "Mean score", data: e.map((x) => x.mean), backgroundColor: "rgba(245,158,11,.7)" }] },
      options: o,
    });
  }

  function renderShape(body, D) {
    const d = D.depth.filter((x) => x.d <= 10);
    body.innerHTML = `
      <div class="grid-3" style="margin-bottom:12px">
        ${kpi("Comments that are replies", `${D.reply_share}%`, "the rest are top-level")}
        ${kpi("Top-level comments answered", `${D.toplevel_reply_rate}%`, "received at least one reply")}
        ${kpi("Deeper than 5 levels", `${D.depth.filter((x) => x.d > 5).reduce((s, x) => s + x.pct, 0).toFixed(1)}%`, "of all comments")}
      </div>
      <div class="grid-2" style="align-items:start;grid-template-columns:2fr 1fr">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Comments by nesting depth (1 = top-level)</div>
          <div class="chart-box-sm"><canvas id="dyDepthChart"></canvas></div>
        </div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>Depth</th><th class="num">Comments</th><th class="num">Share</th><th class="num">At or deeper</th></tr></thead>
          <tbody>${D.depth
            .map((x, i) => `<tr><td>${x.d >= 12 ? "12+" : x.d === 1 ? "1 (top-level)" : x.d}</td><td class="num">${fmtInt(x.n)}</td><td class="num">${x.pct}%</td><td class="num muted">${D.depth.slice(i).reduce((s, y) => s + y.pct, 0).toFixed(1)}%</td></tr>`)
            .join("")}</tbody>
        </table></div>
      </div>
    `;
    const o = chartOpts();
    o.plugins.legend.display = false;
    o.scales.y.ticks.callback = (v) => `${v}%`;
    renderChart("dyDepthChart", {
      type: "bar",
      data: { labels: d.map((x) => (x.d >= 12 ? "12+" : String(x.d))), datasets: [{ label: "Share", data: d.map((x) => x.pct), backgroundColor: "rgba(52,211,153,.7)" }] },
      options: o,
    });
  }

  return { render, getSubtabs: st.getSubtabs, getActiveSubtab: st.getActiveSubtab, setSubtab: st.setSubtab };
}
