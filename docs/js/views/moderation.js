// Moderation: removal mix over time, who gets removed for replying to whom, nuke events, most-removed threads, account age.

import { authorHtml, endStateBadge, esc, fmtInt } from "../api.js";
import { chartOpts, renderChart } from "../charts.js";
import { bindSeg, callout, fmtHours, header, kpi, mountSortableTable, segBar, subtabbed } from "./_ui.js";

const TABS = [
  { key: "trends", label: "Removal Mix" },
  { key: "targets", label: "Reply Targets" },
  { key: "nukes", label: "Nuke Events" },
  { key: "threads", label: "Most-Removed Threads" },
  { key: "age", label: "By Account Age" },
];

const GROUP_LBL = { mod: "Moderators", modpet: "Modpets", other: "Everyone else" };

export function createModerationView(ctx, nav) {
  const st = subtabbed(TABS, "trends");
  const ui = { tgtGroup: "all" };

  function render(el) {
    st.state.container = el;
    st.state.render = render;
    const D = ctx.insights.moderation;
    const T = D.totals;
    const tab = st.state.tab;
    const removed = T.filter + T.mod + T.nuke;
    el.innerHTML = `
      ${header(
        "Moderation",
        "Every comment's removal status is recorded directly (auto-filter, moderator, nuke, or self-deleted), which makes this the most reliable signal in the archive. Removal <i>time</i> is not recorded, only which comments ended up removed."
      )}
      <div class="grid-5" style="margin-bottom:14px">
        ${kpi("Removed", fmtInt(removed), `${((100 * removed) / Math.max(1, T.comments)).toFixed(2)}% of ${fmtInt(T.comments)} comments`, "var(--rose)")}
        ${kpi("Auto-filtered", fmtInt(T.filter), "communityFilter / spam filter")}
        ${kpi("Mod-removed", fmtInt(T.mod), "individual moderator removals")}
        ${kpi("Nuked", fmtInt(T.nuke), "bulk wipes of a user's comments")}
        ${kpi("Self-deleted", fmtInt(T.deleted), "deleted by their author")}
      </div>
      <div class="card"><div class="card-head">${segBar("mdTabs", TABS, tab)}</div><div id="mdBody"></div></div>
    `;
    bindSeg(el, "mdTabs", (k) => {
      st.setSubtab(k);
      nav?.syncSubtabs?.();
    });
    const body = el.querySelector("#mdBody");
    if (tab === "trends") renderTrends(body, D);
    else if (tab === "targets") renderTargets(body, D);
    else if (tab === "nukes") renderNukes(body, D);
    else if (tab === "threads") renderThreads(body, D);
    else renderAge(body, D);
  }

  function renderTrends(body, D) {
    const w = D.weekly.filter((x) => ctx.weekInSpan(weekStart(x.week)));
    body.innerHTML = `
      <div class="kpi-label" style="margin-bottom:6px">Weekly removals by type (bars) and overall removal rate (line)</div>
      <div class="chart-box"><canvas id="mdTrendChart"></canvas></div>
      <div class="muted" style="font-size:11.5px;margin-top:8px">The final week is partial. "Pending" removal states are folded into their type.</div>
    `;
    const o = chartOpts();
    o.scales.x.stacked = true;
    o.scales.y.stacked = true;
    o.scales.y1 = { position: "right", grid: { drawOnChartArea: false }, ticks: { color: "#fb7185", callback: (v) => `${v}%`, font: { family: "'IBM Plex Mono', monospace", size: 10 } } };
    renderChart("mdTrendChart", {
      type: "bar",
      data: {
        labels: w.map((x) => x.week),
        datasets: [
          { label: "Auto-filtered", data: w.map((x) => x.filter), backgroundColor: "rgba(251,146,60,.65)", stack: "r" },
          { label: "Mod-removed", data: w.map((x) => x.mod), backgroundColor: "rgba(56,189,248,.65)", stack: "r" },
          { label: "Nuked", data: w.map((x) => x.nuke), backgroundColor: "rgba(251,113,133,.7)", stack: "r" },
          {
            type: "line",
            label: "Removal rate",
            data: w.map((x) => +((100 * (x.filter + x.mod + x.nuke)) / Math.max(1, x.comments)).toFixed(2)),
            borderColor: "#fb7185",
            yAxisID: "y1",
            tension: 0.25,
            pointRadius: 2,
          },
        ],
      },
      options: o,
    });
  }

  function renderTargets(body, D) {
    const rt = Object.fromEntries(D.reply_targets.map((r) => [r.group, r]));
    body.innerHTML = `
      ${callout(
        `Replies to <b>moderator</b> comments are removed <b>${rt.mod.rate}%</b> of the time vs <b>${rt.other.rate}%</b> for replies to everyone else (${(rt.mod.rate / Math.max(0.01, rt.other.rate)).toFixed(2)}×). Replies to <b>modpets</b>: ${rt.modpet.rate}%. Top-level comments on mod posts: ${rt.mod.top_rate}% vs ${rt.other.top_rate}%. Removal here = filter, mod removal or nuke (self-deletes excluded).`
      )}
      <div class="grid-2" style="margin-bottom:14px">
        <div><div class="kpi-label" style="margin-bottom:6px">Removal rate by who is being replied to</div><div class="chart-box-sm"><canvas id="mdTgtChart"></canvas></div></div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>Replying to</th><th class="num">Replies</th><th class="num">Removed</th><th class="num">Rate</th><th class="num">Top-level rate</th></tr></thead>
          <tbody>${["mod", "modpet", "other"]
            .map((g) => `<tr><td>${GROUP_LBL[g]}</td><td class="num">${fmtInt(rt[g].replies)}</td><td class="num">${fmtInt(rt[g].removed)}</td><td class="num"><b>${rt[g].rate}%</b></td><td class="num">${rt[g].top_rate}%</td></tr>`)
            .join("")}</tbody>
        </table></div>
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
        <div class="kpi-label">Per user (150+ replies received): how often replies to them get removed</div>
        ${segBar("tgtGrp", [
          { key: "all", label: "All" },
          { key: "mod", label: "Moderators" },
          { key: "modpet", label: "Modpets" },
        ], ui.tgtGroup)}
      </div>
      <div id="tgtTable"></div>
    `;
    const o = chartOpts();
    o.plugins.legend.display = true;
    o.scales.y.ticks.callback = (v) => `${v}%`;
    renderChart("mdTgtChart", {
      type: "bar",
      data: {
        labels: ["Moderators", "Modpets", "Everyone else"],
        datasets: [
          { label: "Replies", data: ["mod", "modpet", "other"].map((g) => rt[g].rate), backgroundColor: "rgba(251,113,133,.7)" },
          { label: "Top-level on their posts", data: ["mod", "modpet", "other"].map((g) => rt[g].top_rate), backgroundColor: "rgba(121,135,158,.6)" },
        ],
      },
      options: o,
    });
    const draw = () => {
      const rows = D.per_target.filter((r) => ui.tgtGroup === "all" || r.group === ui.tgtGroup);
      mountSortableTable(body.querySelector("#tgtTable"), {
        rows,
        sortKey: ui.tgtGroup === "all" ? "x_base" : "replies",
        cols: [
          { key: "author", label: "User", render: (r) => authorHtml(r.author, r.tier) },
          { key: "replies", label: "Replies received", num: true, render: (r) => fmtInt(r.replies) },
          { key: "repliers", label: "Distinct repliers", num: true, render: (r) => fmtInt(r.repliers) },
          { key: "removed", label: "Removed", num: true, render: (r) => fmtInt(r.removed) },
          { key: "rate", label: "Rate", num: true, render: (r) => `${r.rate}%` },
          { key: "x_base", label: "× baseline", num: true, render: (r) => (r.x_base >= 1.5 ? `<span class="sig-pill sig-mod">${r.x_base}×</span>` : `${r.x_base}×`) },
        ],
      });
    };
    bindSeg(body, "tgtGrp", (k) => {
      ui.tgtGroup = k;
      draw();
    });
    draw();
  }

  function renderNukes(body, D) {
    const rows = D.nuke_events.filter((n) => ctx.inSpan(n.day));
    body.innerHTML = `
      ${callout(`A <b>nuke event</b> is one account having 5+ comments nuked on the same UTC day (grouped by comment date, since removal time isn't recorded). Lifespan is from the account's first to last comment in the archive.`)}
      <div id="nukeTable"></div>
    `;
    mountSortableTable(body.querySelector("#nukeTable"), {
      rows,
      sortKey: "day",
      cols: [
        { key: "day", label: "Day", render: (n) => `<span class="mono">${n.day}</span>` },
        { key: "author", label: "Account", render: (n) => authorHtml(n.author, n.tier) },
        { key: "nuked", label: "Nuked", num: true, render: (n) => `<span style="color:var(--rose);font-weight:600">${fmtInt(n.nuked)}</span>` },
        { key: "span_min", label: "Comment window", num: true, render: (n) => fmtHours(n.span_min / 60) },
        { key: "total_cmts", label: "Total cmts", num: true, render: (n) => fmtInt(n.total_cmts) },
        { key: "lifespan_d", label: "Lifespan", num: true, render: (n) => fmtHours(n.lifespan_d * 24) },
        { key: "end_state", label: "Status", sort: false, render: (n) => endStateBadge(n.end_state, n.gone_days) },
      ],
      empty: "No nuke events in the selected span.",
    });
  }

  function renderThreads(body, D) {
    const rows = D.removed_threads.filter((t) => ctx.inSpan(t.day));
    body.innerHTML = `<div id="thrTable"></div>`;
    mountSortableTable(body.querySelector("#thrTable"), {
      rows,
      sortKey: "removed_cmts",
      cols: [
        { key: "day", label: "Day", render: (t) => `<span class="mono muted">${t.day}</span>` },
        { key: "title", label: "Thread", render: (t) => `<span class="post-link" data-post-id="${t.id}" data-post-uuid="${esc(t.uuid)}" data-post-month="${t.month}">${esc(t.title)}</span>${t.is_stickied ? ' <span class="pill pill-modpet">sticky</span>' : ""}` },
        { key: "author", label: "OP", render: (t) => authorHtml(t.author, t.tier) },
        { key: "removed_cmts", label: "Removed cmts", num: true, render: (t) => `<span style="color:var(--rose);font-weight:600">${fmtInt(t.removed_cmts)}</span>` },
        { key: "peak_comments", label: "Comments", num: true, render: (t) => fmtInt(t.peak_comments) },
        { key: "removed_pct", label: "Share", num: true, render: (t) => `${t.removed_pct}%` },
        { key: "peak_score", label: "Score", num: true, render: (t) => fmtInt(t.peak_score) },
      ],
      empty: "No threads in the selected span.",
    });
  }

  function renderAge(body, D) {
    const rows = (D.removal_by_age || []).filter((r) => r.total > 0);
    const known = rows.reduce((s, r) => s + r.total, 0);
    body.innerHTML = `
      ${callout(
        `Account age comes from scraped profile pages, which exist for only some users, so this covers <b>${fmtInt(known)}</b> of ${fmtInt(D.totals.comments)} comments (${((100 * known) / Math.max(1, D.totals.comments)).toFixed(0)}%). Age is measured at the time of each comment.`,
        true
      )}
      <div class="chart-box-sm"><canvas id="mdAgeChart"></canvas></div>
    `;
    const o = chartOpts();
    o.plugins.legend.display = false;
    o.scales.y.ticks.callback = (v) => `${v}%`;
    o.plugins.tooltip.callbacks = { afterLabel: (c) => `${fmtInt(rows[c.dataIndex].removed)} of ${fmtInt(rows[c.dataIndex].total)} comments` };
    renderChart("mdAgeChart", {
      type: "bar",
      data: { labels: rows.map((r) => `account age ${r.cohort}`), datasets: [{ label: "Removal rate", data: rows.map((r) => r.rate), backgroundColor: "rgba(251,113,133,.7)" }] },
      options: o,
    });
  }

  function weekStart(isoWeek) {
    const [y, w] = isoWeek.split("-W").map(Number);
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const mon = new Date(jan4);
    mon.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (w - 1) * 7);
    return mon.toISOString().slice(0, 10);
  }

  return { render, getSubtabs: st.getSubtabs, getActiveSubtab: st.getActiveSubtab, setSubtab: st.setSubtab };
}
