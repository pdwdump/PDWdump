// Community Health: newcomer retention cohorts, voice concentration, most-replied-to users, and conversation pairs.

import { authorHtml, fmtInt } from "../api.js";
import { chartOpts, renderChart } from "../charts.js";
import { bindSeg, callout, header, kpi, mountSortableTable, segBar, subtabbed } from "./_ui.js";

const TABS = [
  { key: "retention", label: "Newcomer Retention" },
  { key: "concentration", label: "Voice Concentration" },
  { key: "replied", label: "Most Replied-To" },
  { key: "pairs", label: "Conversation Pairs" },
];

export function createCommunityView(ctx, nav) {
  const st = subtabbed(TABS, "retention");

  function render(el) {
    st.state.container = el;
    st.state.render = render;
    const D = ctx.insights.community;
    const tab = st.state.tab;
    const conc = D.concentration.slice(0, -1); // drop partial final week
    const lastC = conc[conc.length - 1] || {};
    const firstC = conc[0] || {};
    const ret = D.retention.filter((r) => r.ret.length >= 4);
    const avgRet4 = ret.length ? ret.reduce((s, r) => s + r.ret[3], 0) / ret.length : null;
    el.innerHTML = `
      ${header(
        "Community Health",
        "Who stays, who carries the conversation, and who talks to whom. Built from exact activity timestamps and reply threading."
      )}
      <div class="grid-4" style="margin-bottom:14px">
        ${kpi("Newcomers active 4 weeks later", avgRet4 == null ? "—" : `${avgRet4.toFixed(0)}%`, "average across weekly cohorts")}
        ${kpi("Users writing half of all activity", fmtInt(lastC.top50_share_users), `latest full week, of ${fmtInt(lastC.authors)} active (was ${fmtInt(firstC.top50_share_users)})`)}
        ${kpi("Top 1% share", `${lastC.top1_pct ?? "—"}%`, `of a week's posts + comments (was ${firstC.top1_pct ?? "—"}%)`)}
        ${kpi("Two-way conversation pairs", fmtInt(D.pairs.length), "12+ replies in each direction")}
      </div>
      <div class="card"><div class="card-head">${segBar("cmTabs", TABS, tab)}</div><div id="cmBody"></div></div>
    `;
    bindSeg(el, "cmTabs", (k) => {
      st.setSubtab(k);
      nav?.syncSubtabs?.();
    });
    const body = el.querySelector("#cmBody");
    if (tab === "retention") renderRetention(body, D);
    else if (tab === "concentration") renderConcentration(body, conc, D);
    else if (tab === "replied") renderReplied(body, D);
    else renderPairs(body, D);
  }

  function renderRetention(body, D) {
    const rows = D.retention;
    const maxK = Math.max(...rows.map((r) => r.ret.length), 0);
    const cell = (v) => {
      if (v == null) return `<td></td>`;
      const a = Math.min(0.9, 0.08 + v / 60);
      return `<td class="ret-cell" style="background:rgba(52,211,153,${a.toFixed(2)});color:${v >= 30 ? "#06281d" : "var(--ink-2)"}">${v.toFixed(0)}</td>`;
    };
    body.innerHTML = `
      ${callout(
        `Each row is a <b>cohort</b>: accounts whose first post or comment in the archive fell in that week. Cells show the % of the cohort active again <i>k</i> weeks later. The first three weeks of the scrape are skipped because they mostly "discover" long-standing users rather than true newcomers. "Still active" = active in any of the last 3 complete weeks (blank for cohorts too new to measure).`
      )}
      <div class="table-wrap"><table class="data" style="font-size:11.5px">
        <thead><tr><th>Cohort week</th><th class="num">New users</th>${Array.from({ length: maxK }, (_, k) => `<th class="num">+${k + 1}w</th>`).join("")}<th class="num">Still active</th></tr></thead>
        <tbody>${rows
          .map(
            (r) => `<tr><td class="mono">${r.week}</td><td class="num">${fmtInt(r.size)}</td>${Array.from({ length: maxK }, (_, k) => cell(r.ret[k])).join("")}<td class="num">${r.ret.length >= 3 ? `<b>${r.still_active}%</b>` : '<span class="muted" title="cohort overlaps the still-active window">—</span>'}</td></tr>`
          )
          .join("")}</tbody>
      </table></div>
    `;
  }

  function renderConcentration(body, conc, D) {
    body.innerHTML = `
      ${callout(`How concentrated is the conversation? Each week, users are ranked by posts + comments. Lines show the share of all activity produced by the top 1% and top 10%; bars count how many users it takes to produce half of everything.`)}
      <div class="chart-box"><canvas id="cmConcChart"></canvas></div>
      <div class="grid-2" style="margin-top:14px;align-items:start">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Week by week</div>
          <div id="cmConcWeeks"></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">The loudest accounts: share of all posts + comments in the archive</div>
          <div id="cmTopVoices"></div>
        </div>
      </div>
    `;
    mountSortableTable(body.querySelector("#cmConcWeeks"), {
      cols: [
        { key: "week", label: "Week", render: (x) => `<span class="mono">${x.week}</span>` },
        { key: "authors", label: "Active users", num: true, render: (x) => fmtInt(x.authors) },
        { key: "top1_pct", label: "Top 1% share", num: true, render: (x) => `${x.top1_pct}%` },
        { key: "top10_pct", label: "Top 10% share", num: true, render: (x) => `${x.top10_pct}%` },
        { key: "top50_share_users", label: "Users making half", num: true, render: (x) => fmtInt(x.top50_share_users) },
      ],
      rows: [...conc].reverse(),
      sortKey: "week",
      pageSize: 16,
    });
    mountSortableTable(body.querySelector("#cmTopVoices"), {
      cols: [
        { key: "author", label: "User", render: (r) => authorHtml(r.author, r.tier) },
        { key: "share", label: "Share", num: true, render: (r) => `<b>${r.share}%</b>` },
        { key: "comments", label: "Comments", num: true, render: (r) => fmtInt(r.comments) },
        { key: "posts", label: "Posts", num: true, render: (r) => fmtInt(r.posts) },
        { key: "active_days", label: "Active days", num: true, render: (r) => fmtInt(r.active_days) },
      ],
      rows: D.top_voices || [],
      sortKey: "share",
      pageSize: 16,
    });
    const o = chartOpts();
    o.scales.y.ticks.callback = (v) => `${v}%`;
    o.scales.y1 = { position: "right", grid: { drawOnChartArea: false }, ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } } };
    renderChart("cmConcChart", {
      type: "bar",
      data: {
        labels: conc.map((x) => x.week),
        datasets: [
          { type: "line", label: "Top 10% share", data: conc.map((x) => x.top10_pct), borderColor: "#22d3ee", tension: 0.25 },
          { type: "line", label: "Top 1% share", data: conc.map((x) => x.top1_pct), borderColor: "#f59e0b", tension: 0.25 },
          { label: "Users producing half of activity", data: conc.map((x) => x.top50_share_users), backgroundColor: "rgba(121,135,158,.35)", yAxisID: "y1" },
        ],
      },
      options: o,
    });
  }

  function renderReplied(body, D) {
    body.innerHTML = `
      ${callout(`Users whose comments draw the most direct replies (self-replies excluded). "Per comment" = replies received ÷ comments written, a rough measure of how provocative or central someone is.`)}
      <div id="repTable"></div>
    `;
    mountSortableTable(body.querySelector("#repTable"), {
      rows: D.most_replied,
      sortKey: "replies",
      cols: [
        { key: "author", label: "User", render: (r) => authorHtml(r.author, r.tier) },
        { key: "replies", label: "Replies received", num: true, render: (r) => fmtInt(r.replies) },
        { key: "repliers", label: "Distinct repliers", num: true, render: (r) => fmtInt(r.repliers) },
        { key: "cmts", label: "Comments written", num: true, render: (r) => fmtInt(r.cmts) },
        { key: "per_cmt", label: "Per comment", num: true, render: (r) => r.per_cmt },
        { key: "removed_pct", label: "Replies removed", num: true, render: (r) => `${r.removed_pct}%` },
      ],
    });
  }

  function renderPairs(body, D) {
    body.innerHTML = `
      ${callout(`Pairs of users who reply to each other at least 12 times in <b>both</b> directions. "Balance" near 1.0 means an even back-and-forth; low balance means one side does most of the replying.`)}
      <div id="pairTable"></div>
    `;
    mountSortableTable(body.querySelector("#pairTable"), {
      rows: D.pairs,
      sortKey: "total",
      cols: [
        { key: "a", label: "User A", render: (r) => authorHtml(r.a, r.a_tier) },
        { key: "a_to_b", label: "A → B", num: true, render: (r) => fmtInt(r.a_to_b) },
        { key: "b_to_a", label: "B → A", num: true, render: (r) => fmtInt(r.b_to_a) },
        { key: "b", label: "User B", render: (r) => authorHtml(r.b, r.b_tier) },
        { key: "total", label: "Total", num: true, render: (r) => `<b>${fmtInt(r.total)}</b>` },
        { key: "balance", label: "Balance", num: true, render: (r) => r.balance.toFixed(2) },
      ],
    });
  }

  return { render, getSubtabs: st.getSubtabs, getActiveSubtab: st.getActiveSubtab, setSubtab: st.setSubtab };
}
