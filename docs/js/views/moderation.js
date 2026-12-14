// Moderation: removal mix over time, who gets removed for replying to whom, nuke events, most-removed threads, account age.

import { authorHtml, endStateBadge, esc, fmtInt, privPill } from "../api.js";
import { chartOpts, renderChart } from "../charts.js";
import { bindSeg, callout, fmtHours, header, kpi, mountSortableTable, segBar, subtabbed } from "./_ui.js";

const TABS = [
  { key: "trends", label: "Removal Mix" },
  { key: "targets", label: "Reply Targets" },
  { key: "nukes", label: "Nuke Events" },
  { key: "ban_triggers", label: "Ban Triggers" },
  { key: "threads", label: "Most-Removed Threads" },
  { key: "age", label: "By Account Age" },
];

const GROUP_LBL = { mod: "Moderators", modpet: "Modpets", other: "Everyone else" };

export function createModerationView(ctx, nav) {
  const st = subtabbed(TABS, "trends");
  const ui = { tgtGroup: "all", nukeWeek: "" };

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
    else if (tab === "ban_triggers") renderBanTriggers(body, D);
    else if (tab === "threads") renderThreads(body, D);
    else renderAge(body, D);
  }

  function renderTrends(body, D) {
    const w = D.weekly.filter((x) => ctx.weekInSpan(weekStart(x.week)));
    body.innerHTML = `
      <div class="kpi-label" style="margin-bottom:6px">Weekly removals by type (bars) and overall removal rate (line)</div>
      <div class="chart-box"><canvas id="mdTrendChart"></canvas></div>
      <div class="muted" style="font-size:11.5px;margin-top:8px">The final week is partial. "Pending" removal states are folded into their type.</div>
      <div class="grid-2" style="margin-top:14px;align-items:start;grid-template-columns:2fr 1fr">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Week by week</div>
          <div id="mdWeeks"></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Removal states as recorded</div>
          <div id="mdSources"></div>
        </div>
      </div>
    `;
    const remRate = (x) => (100 * (x.filter + x.mod + x.nuke)) / Math.max(1, x.comments);
    mountSortableTable(body.querySelector("#mdWeeks"), {
      cols: [
        { key: "week", label: "Week", render: (x) => `<span class="mono">${x.week}</span>` },
        { key: "comments", label: "Comments", num: true, render: (x) => fmtInt(x.comments) },
        { key: "filter", label: "Auto-filtered", num: true, render: (x) => fmtInt(x.filter) },
        { key: "mod", label: "Mod-removed", num: true, render: (x) => fmtInt(x.mod) },
        { key: "nuke", label: "Nuked", num: true, render: (x) => fmtInt(x.nuke) },
        { key: "deleted", label: "Self-deleted", num: true, render: (x) => fmtInt(x.deleted) },
        { key: "rate", label: "Removal rate", num: true, sort: remRate, render: (x) => `<b style="color:var(--rose)">${remRate(x).toFixed(2)}%</b>` },
      ],
      rows: [...w].reverse(),
      sortKey: "week",
      pageSize: 16,
    });
    const SRC_LBL = {
      communityFilter: "Auto-filtered", communityFilterPending: "Auto-filter (pending)", nuke: "Nuked (user banned)",
      nukePending: "Nuke (pending)", moderator: "Removed by a moderator", moderatorPending: "Moderator (pending)",
      deleted: "Removed + deleted", spamFilterPending: "Spam filter (pending)",
    };
    const srcRows = Object.entries(D.removal_sources || {}).map(([k, n]) => ({ k, n }));
    const srcTot = Math.max(1, srcRows.reduce((s, r) => s + r.n, 0));
    mountSortableTable(body.querySelector("#mdSources"), {
      cols: [
        { key: "k", label: "State", render: (r) => `${SRC_LBL[r.k] || r.k}<div class="mono muted" style="font-size:10.5px">${r.k}</div>` },
        { key: "n", label: "Comments", num: true, render: (r) => fmtInt(r.n) },
        { key: "pct", label: "Share", num: true, sort: (r) => r.n, render: (r) => `${((100 * r.n) / srcTot).toFixed(1)}%` },
      ],
      rows: srcRows,
      sortKey: "n",
      pageSize: 12,
    });
    const o = chartOpts();
    o.scales.x.stacked = true;
    o.scales.y.stacked = true;
    o.scales.y1 = { position: "right", grid: { drawOnChartArea: false }, ticks: { color: "#fb7185", callback: (v) => `${v}%`, font: { family: "'IBM Plex Mono', monospace", size: 10 } } };
    o.onClick = (_e, els) => {
      if (!els.length) return;
      const wk = w[els[0].index]?.week;
      if (!wk) return;
      ui.nukeWeek = wk;
      st.setSubtab("nukes");
      nav?.syncSubtabs?.();
    };
    o.onHover = (e, els) => {
      if (e?.native?.target) e.native.target.style.cursor = els.length ? "pointer" : "default";
    };
    o.plugins.tooltip.callbacks = { footer: () => "Click bar to inspect that week's Nuke Events" };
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
    const wkStart = ui.nukeWeek ? weekStart(ui.nukeWeek) : "";
    const wkEnd = wkStart ? (() => { const d = new Date(wkStart + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 6); return d.toISOString().slice(0, 10); })() : "";
    const rows = D.nuke_events.filter((n) => ctx.inSpan(n.day) && (!wkStart || (n.day >= wkStart && n.day <= wkEnd)));
    body.innerHTML = `
      ${callout(`A <b>nuke event</b> is one account having 5+ comments nuked on the same UTC day (grouped by comment date, since removal time isn't recorded). Lifespan is from the account's first to last comment in the archive. Click any day to open it in Timespan Explorer.`)}
      ${wkStart ? `<div style="margin-bottom:10px"><button class="filter-chip" id="clearNukeWk">Week ${esc(ui.nukeWeek)} (${wkStart} → ${wkEnd}) ✕</button></div>` : ""}
      <div id="nukeTable"></div>
    `;
    body.querySelector("#clearNukeWk")?.addEventListener("click", () => {
      ui.nukeWeek = "";
      renderNukes(body, D);
    });
    mountSortableTable(body.querySelector("#nukeTable"), {
      rows,
      sortKey: "day",
      cols: [
        { key: "day", label: "Day", render: (n) => `<span class="link-go mono" data-open-day="${n.day}" title="Open day in Timespan Explorer">${n.day}</span>` },
        { key: "author", label: "Account", render: (n) => authorHtml(n.author, n.tier) },
        { key: "nuked", label: "Nuked", num: true, render: (n) => `<span style="color:var(--rose);font-weight:600">${fmtInt(n.nuked)}</span>` },
        { key: "span_min", label: "Comment window", num: true, render: (n) => fmtHours(n.span_min / 60) },
        { key: "total_cmts", label: "Total cmts", num: true, render: (n) => fmtInt(n.total_cmts) },
        { key: "lifespan_d", label: "Lifespan", num: true, render: (n) => fmtHours(n.lifespan_d * 24) },
        { key: "end_state", label: "Status", sort: false, render: (n) => endStateBadge(n.end_state, n.gone_days, n.gone_hours) },
      ],
      empty: "No nuke events in the selected span.",
    });
    body.querySelectorAll("[data-open-day]").forEach((el) =>
      el.addEventListener("click", () => nav?.openDay?.(el.dataset.openDay))
    );
  }

  function renderBanTriggers(body, D) {
    const bt = D.ban_triggers || {};
    const threads = (bt.threads || []).filter((t) => ctx.inSpan(t.day));
    const kws = bt.keywords || [];
    body.innerHTML = `
      ${callout(
        `Tracks what confirmed <b>banned / nuked</b> accounts were doing in their final 48 hours before going dark (${fmtInt(bt.preban_docs || 0)} surviving pre-ban comments). Threads with 3+ soon-to-be-banned accounts highlight ban-wave flashpoints; words are ranked by over-representation vs. the sitewide comment baseline.`
      )}
      <div class="grid-2" style="align-items:start;grid-template-columns:1.5fr 1fr;margin-bottom:14px">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Ban-wave flashpoint threads (3+ accounts banned within 48h of commenting)</div>
          <div id="btThreads"></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Pre-ban 48h vocabulary lift (vs. site baseline)</div>
          ${kws.length ? `<div class="chart-box-sm" style="margin-bottom:10px"><canvas id="btKwChart"></canvas></div>` : ""}
          <div id="btKws"></div>
        </div>
      </div>
    `;
    mountSortableTable(body.querySelector("#btThreads"), {
      rows: threads,
      sortKey: "banned_users",
      cols: [
        { key: "day", label: "Day", render: (t) => `<span class="mono muted">${t.day}</span>` },
        { key: "title", label: "Thread", render: (t) => `<span class="post-link" data-post-id="${t.id}" data-post-uuid="${esc(t.uuid)}" data-post-month="${t.month}">${esc(t.title)}</span>${t.is_stickied ? ' <span class="pill pill-modpet">sticky</span>' : ""}` },
        { key: "banned_users", label: "Banned accts", num: true, render: (t) => `<span style="color:var(--rose);font-weight:600">${fmtInt(t.banned_users)}</span>` },
        { key: "peak_comments", label: "Cmts", num: true, render: (t) => fmtInt(t.peak_comments) },
        { key: "sample_users", label: "Sample accounts", sort: false, render: (t) => (t.sample_users || []).slice(0, 4).map((u) => `<span class="author-link mono" style="font-size:11px" data-author="${esc(u)}">${esc(u)}</span>`).join(", ") },
      ],
      empty: "No multi-account ban-trigger threads in this span.",
    });
    mountSortableTable(body.querySelector("#btKws"), {
      rows: kws,
      sortKey: "lift",
      pageSize: 15,
      cols: [
        { key: "word", label: "Word", render: (k) => `<span class="mono"><b>${esc(k.word)}</b></span>` },
        { key: "lift", label: "× baseline", num: true, render: (k) => `<span class="sig-pill sig-mod">${k.lift}×</span>` },
        { key: "preban_hits", label: "Pre-ban hits", num: true, render: (k) => fmtInt(k.preban_hits) },
      ],
      empty: "Not enough surviving pre-ban text.",
    });
    if (kws.length) {
      const top = kws.slice(0, 12);
      const o = chartOpts();
      o.indexAxis = "y";
      o.plugins.legend.display = false;
      o.scales.x.ticks.callback = (v) => `${v}×`;
      renderChart("btKwChart", {
        type: "bar",
        data: { labels: top.map((k) => k.word), datasets: [{ label: "Lift vs baseline", data: top.map((k) => k.lift), backgroundColor: "rgba(251,113,133,.72)" }] },
        options: o,
      });
    }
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
      <div class="grid-2" style="margin-top:14px;align-items:start;grid-template-columns:1fr 2fr">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">By account age</div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Account age</th><th class="num">Comments</th><th class="num">Removed</th><th class="num">Rate</th></tr></thead>
            <tbody>${rows.map((r) => `<tr><td>${r.cohort}</td><td class="num">${fmtInt(r.total)}</td><td class="num">${fmtInt(r.removed)}</td><td class="num"><b style="color:var(--rose)">${r.rate}%</b></td></tr>`).join("")}</tbody>
          </table></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">By user type (every profiled user, all comments)</div>
          <div id="mdTierTable"></div>
        </div>
      </div>
    `;
    mountSortableTable(body.querySelector("#mdTierTable"), {
      cols: [
        { key: "tier", label: "Type", render: (r) => privPill(r.tier) },
        { key: "accounts", label: "Accounts", num: true, render: (r) => fmtInt(r.accounts) },
        { key: "comments", label: "Comments", num: true, render: (r) => fmtInt(r.comments) },
        { key: "removed", label: "Removed", num: true, render: (r) => fmtInt(r.removed) },
        { key: "nuked", label: "Nuked", num: true, render: (r) => fmtInt(r.nuked) },
        { key: "rate", label: "Removal rate", num: true, render: (r) => `<b style="color:var(--rose)">${r.rate}%</b>` },
      ],
      rows: D.by_tier || [],
      sortKey: "rate",
      pageSize: 14,
    });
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
