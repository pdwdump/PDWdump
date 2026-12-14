// Sticky Economy: what a sticky is worth, how fast mods pick, who wins repost races, and the modpet ledger.

import { authorHtml, endStateBadge, esc, fmtInt } from "../api.js";
import { chartOpts, renderChart } from "../charts.js";
import { bindSeg, callout, fmtHours, header, kpi, mountSortableTable, segBar, subtabbed } from "./_ui.js";

const TABS = [
  { key: "value", label: "Value of a Sticky" },
  { key: "watch", label: "5-Min Front-Page Watch" },
  { key: "races", label: "Repost Races" },
  { key: "ledger", label: "Modpet Ledger" },
  { key: "concentration", label: "Concentration" },
];

const GROUP_LBL = { modpet: "Modpets", mod: "Moderators", other: "Everyone else" };

function postCell(p) {
  return `<span class="post-link" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${p.month}">${esc(p.title || "#" + p.id)}</span>`;
}

export function createStickyView(ctx, nav) {
  const st = subtabbed(TABS, "value");
  const ui = { raceGroup: "modpet", raceQuery: "", ledgerModpetsOnly: false };

  function render(el) {
    st.state.container = el;
    st.state.render = render;
    const D = ctx.insights.sticky;
    const tab = st.state.tab;

    el.innerHTML = `
      ${header(
        "Sticky Economy",
        "Stickies are the front page. This view measures what a sticky is worth, how mods pick them, and who receives them. Sticky labels are a lower bound (see caveat), so every comparison is relative."
      )}
      <div class="card"><div class="card-head">${segBar("stTabs", TABS, tab)}</div><div id="stBody"></div></div>
    `;
    bindSeg(el, "stTabs", (k) => {
      st.setSubtab(k);
      nav?.syncSubtabs?.();
    });
    const body = el.querySelector("#stBody");
    if (tab === "value") renderValue(body, D);
    else if (tab === "watch") renderWatch(body, D);
    else if (tab === "races") renderRaces(body, D);
    else if (tab === "ledger") renderLedger(body, D);
    else renderConcentration(body, D);
  }

  function renderWatch(body, D) {
    const ws = D.watch_stats;
    if (!ws || !ws.posts_watched) {
      body.innerHTML = callout("No 5-minute front-page watch snapshots recorded yet.", true);
      return;
    }
    const qUnpins = ws.quick_unpins || [];
    body.innerHTML = `
      ${callout(
        `Since <b>${esc(D.timing?.watch_since || "recently")}</b>, the front page is polled every 5 minutes (<code>source='watch'</code>). Unlike hourly snapshots, this captures exact <b>sticky dwell time</b>, which hours of the day mods actively pin new posts, and <b>quick-unpins</b> pulled within ~35 minutes.`
      )}
      <div class="grid-4" style="margin-bottom:12px">
        ${kpi("Stickies Watched", fmtInt(ws.posts_watched), `${fmtInt(ws.completed_runs)} completed runs`, "var(--amber)")}
        ${kpi("Median Dwell Time", ws.median_dwell_min != null ? fmtHours(ws.median_dwell_min / 60) : "—", `IQR ${ws.p25_dwell_min != null ? fmtHours(ws.p25_dwell_min / 60) : "—"} → ${ws.p75_dwell_min != null ? fmtHours(ws.p75_dwell_min / 60) : "—"}`)}
        ${kpi("Quick-Unpins (≤35m)", fmtInt(qUnpins.length), "pulled shortly after pinning", "var(--rose)")}
        ${kpi("Watch Start", esc(D.timing?.watch_since || "—"), "±5 min timing precision")}
      </div>
      <div class="grid-2" style="margin-bottom:14px">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Sticky dwell-time distribution (completed runs)</div>
          <div class="chart-box-sm"><canvas id="stWatchDwellChart"></canvas></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">When new stickies appear (by UTC hour)</div>
          <div class="chart-box-sm"><canvas id="stWatchRotChart"></canvas></div>
        </div>
      </div>
      <div class="kpi-label" style="margin-bottom:6px">Quick-unpins (stickied ≤ 35 minutes)</div>
      <div id="stQuickUnpinTbl"></div>
    `;
    const o1 = chartOpts();
    o1.plugins.legend.display = false;
    renderChart("stWatchDwellChart", {
      type: "bar",
      data: { labels: (ws.dwell_hist || []).map((b) => b.label), datasets: [{ label: "Stickies", data: (ws.dwell_hist || []).map((b) => b.n), backgroundColor: "rgba(245,158,11,.72)" }] },
      options: o1,
    });
    const o2 = chartOpts();
    o2.plugins.legend.display = false;
    renderChart("stWatchRotChart", {
      type: "bar",
      data: {
        labels: Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, "0")}h`),
        datasets: [{ label: "New stickies pinned", data: ws.rotation_hours_utc || [], backgroundColor: "rgba(34,211,238,.65)" }],
      },
      options: o2,
    });
    mountSortableTable(body.querySelector("#stQuickUnpinTbl"), {
      rows: qUnpins,
      sortKey: "dwell_min",
      sortDir: 1,
      cols: [
        { key: "day", label: "Day", render: (p) => `<span class="mono muted">${p.day}</span>` },
        { key: "title", label: "Post", render: postCell },
        { key: "author", label: "Author", render: (p) => authorHtml(p.author, p.tier) },
        { key: "dwell_min", label: "Dwell", num: true, render: (p) => `<b style="color:var(--rose)">${p.dwell_min}m</b>` },
        { key: "peak_score", label: "Score", num: true, render: (p) => fmtInt(p.peak_score) },
        { key: "peak_comments", label: "Cmts", num: true, render: (p) => fmtInt(p.peak_comments) },
      ],
      empty: "No quick-unpins observed yet.",
    });
  }

  function renderValue(body, D) {
    const v = D.value;
    const t = D.timing;
    const tot = t.ttl_hist.reduce((s, b) => s + b.n, 0) || 1;
    body.innerHTML = `
      <div class="grid-4" style="margin-bottom:12px">
        ${kpi("Sticky multiplier @12h", v.multiplier ? `${v.multiplier}×` : "—", `median ${fmtInt(v.med12_stickied)} vs ${fmtInt(v.med12_never)} pts`, "var(--amber)")}
        ${kpi("Reached 300+ pts", `${v.hit300.stickied.pct}%`, `of stickied vs ${v.hit300.never.pct}% of never-stickied`, "var(--amber)")}
        ${kpi("Score just before sticky", fmtInt(t.median_score_before), `median of ${fmtInt(t.pre_sticky_n)} posts seen pre-sticky (p75 ${t.pre_sticky_p75})`)}
        ${kpi("Stickied by first sighting", `${((100 * t.stickied_at_first_obs) / tot).toFixed(0)}%`, `${fmtInt(t.stickied_at_first_obs)} posts already pinned when the scraper first saw them`)}
      </div>
      ${callout(
        `<b>How this is measured.</b> Only posts that were still small (≤15 pts) the first time the scraper saw them are compared: ${fmtInt(v.n.stickied)} that were then stickied within 3h vs ${fmtInt(v.n.never)} never observed stickied. Medians over thousands of posts, so the hourly snapshot cadence does not matter. Mods pick posts from /new at a median of <b>${fmtInt(t.median_score_before)}</b> points; the sticky then produces the score, not the other way around.`
      )}
      <div class="grid-2" style="margin-bottom:12px">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Median score by post age (log scale, shaded = 25th–75th percentile)</div>
          <div class="chart-box"><canvas id="stValueChart"></canvas></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Time from posting to first observed sticky</div>
          <div class="chart-box"><canvas id="stTtlChart"></canvas></div>
        </div>
      </div>
      ${callout(
        `<b>Caveat: sticky labels are incomplete.</b> Of ${fmtInt(t.labeled_of_300.posts_300)} posts that reached 300+ points, only ${t.labeled_of_300.pct}% were ever observed with the sticky flag. The scraper sees each post roughly hourly, starting ~30 min after posting, so short or early stickies are missed. Every sticky count on this site is therefore a <b>lower bound</b>, and times are accurate only to about ±1 hour.${
          t.watch_since
            ? ` <b>Since ${t.watch_since}</b> the front page is also checked every 5 minutes, so short stickies are caught and times are accurate to about ±5 min${
                t.labeled_since_watch?.posts_300 >= 20 ? `: ${t.labeled_since_watch.pct}% of the ${fmtInt(t.labeled_since_watch.posts_300)} 300+ posts since then carry the sticky flag` : ""
              }.`
            : ""
        }`,
        true
      )}
      <div class="grid-2" style="margin-top:12px;align-items:start">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Made by the sticky: small at first sighting, stickied within 3h</div>
          <div id="stMadeBy"></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Made it without one: small at first sighting, never observed stickied</div>
          <div id="stOrganic"></div>
        </div>
      </div>
    `;
    const exCols = (withSticky) => [
      { key: "day", label: "Day", render: (x) => `<span class="mono muted">${x.day.slice(5)}</span>` },
      { key: "title", label: "Post", sort: false, render: (x) => `${postCell(x)}<div style="font-size:11px">${authorHtml(x.author, x.tier)}</div>` },
      { key: "early", label: "First seen", num: true, title: "score when the scraper first saw it", render: (x) => fmtInt(x.early) },
      ...(withSticky ? [{ key: "sticky_h", label: "Stickied at", num: true, render: (x) => fmtHours(x.sticky_h) }] : []),
      { key: "peak_score", label: "Peak", num: true, render: (x) => `<b style="color:var(--amber)">${fmtInt(x.peak_score)}</b>` },
    ];
    mountSortableTable(body.querySelector("#stMadeBy"), { cols: exCols(true), rows: v.made_by_sticky || [], sortKey: "peak_score", pageSize: 15 });
    mountSortableTable(body.querySelector("#stOrganic"), { cols: exCols(false), rows: v.organic || [], sortKey: "peak_score", pageSize: 15 });
    const ages = v.curves.stickied.map((c) => c.h);
    const ser = (g, k) => v.curves[g].map((c) => c[k]);
    const o = chartOpts();
    o.scales.y.type = "logarithmic";
    o.scales.x.title = { display: true, text: "hours since posted", color: "#79879e" };
    o.plugins.legend.labels.filter = (item) => !item.text.startsWith("_");
    renderChart("stValueChart", {
      type: "line",
      data: {
        labels: ages.map((h) => `${h}h`),
        datasets: [
          { label: "_s75", data: ser("stickied", "p75"), borderWidth: 0, pointRadius: 0, backgroundColor: "rgba(245,158,11,0.16)", fill: "+1" },
          { label: "_s25", data: ser("stickied", "p25"), borderWidth: 0, pointRadius: 0 },
          { label: "Stickied within 3h", data: ser("stickied", "med"), borderColor: "#f59e0b", backgroundColor: "#f59e0b", tension: 0.25, pointRadius: 2.5 },
          { label: "_n75", data: ser("never", "p75"), borderWidth: 0, pointRadius: 0, backgroundColor: "rgba(56,189,248,0.14)", fill: "+1" },
          { label: "_n25", data: ser("never", "p25"), borderWidth: 0, pointRadius: 0 },
          { label: "Never stickied", data: ser("never", "med"), borderColor: "#38bdf8", backgroundColor: "#38bdf8", tension: 0.25, pointRadius: 2.5 },
        ],
      },
      options: o,
    });
    const o2 = chartOpts();
    o2.plugins.legend.display = false;
    renderChart("stTtlChart", {
      type: "bar",
      data: {
        labels: t.ttl_hist.map((b) => b.label),
        datasets: [{ label: "Posts", data: t.ttl_hist.map((b) => b.n), backgroundColor: "rgba(245,158,11,0.7)" }],
      },
      options: o2,
    });
  }

  function renderRaces(body, D) {
    const r = D.races;
    const o = r.outcome || {};
    const tr = r.tier_rates;
    body.innerHTML = `
      <div class="grid-4" style="margin-bottom:12px">
        ${kpi("Contested stories", fmtInt(r.total), "same link posted by 2+ users within 72h")}
        ${kpi("…that got a sticky", fmtInt(r.with_sticky), `${((100 * r.with_sticky) / Math.max(1, r.total)).toFixed(1)}% of contested stories`)}
        ${kpi("Sticky went to a repost", fmtInt(o.later_won), `vs ${fmtInt(o.first_won)} to the original poster`, "var(--violet)")}
        ${kpi("Modpet repost win rate", `${tr.modpet.win_rate}%`, `vs ${tr.other.win_rate}% for everyone else`, "var(--violet)")}
      </div>
      ${callout(
        `<b>What this shows.</b> When several users post the same story (same X status, YouTube video or article URL), which copy gets stickied? Each user is counted once per story as a "reposter" if someone else posted it first. A reposter "wins" when their copy is stickied while the original is still up (cases where the original was removed are excluded). Reposting is not wrongdoing; the question is whether mods favor some reposters.`
      )}
      <div class="grid-2" style="margin-bottom:14px">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Repost win rate by group (sticky taken over a live original)</div>
          <div class="chart-box-sm"><canvas id="stRaceChart"></canvas></div>
        </div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>Group</th><th class="num">Reposts</th><th class="num">Won sticky</th><th class="num">Win rate</th></tr></thead>
          <tbody>${["modpet", "mod", "other"]
            .map((g) => `<tr><td>${GROUP_LBL[g]}</td><td class="num">${fmtInt(tr[g].later_attempts)}</td><td class="num">${fmtInt(tr[g].later_wins)}</td><td class="num"><b>${tr[g].win_rate}%</b></td></tr>`)
            .join("")}</tbody>
        </table>
        <div class="muted" style="font-size:11.5px;margin-top:8px">Moderators' own reposts are few (${fmtInt(tr.mod.later_attempts)}), so their rate is noisy.</div></div>
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
        <div class="kpi-label">Stories where a later repost got the sticky</div>
        ${segBar("raceGrp", [
          { key: "modpet", label: "Won by modpets" },
          { key: "other", label: "Won by others" },
          { key: "all", label: "All" },
        ], ui.raceGroup)}
        <input id="raceSearch" class="input" type="search" placeholder="Filter title / user…" value="${esc(ui.raceQuery)}" />
      </div>
      <div id="raceTable"></div>
    `;
    const o2 = chartOpts();
    o2.plugins.legend.display = false;
    o2.scales.y.ticks.callback = (v) => `${v}%`;
    renderChart("stRaceChart", {
      type: "bar",
      data: {
        labels: ["Modpets", "Moderators", "Everyone else"],
        datasets: [{ data: [tr.modpet.win_rate, tr.mod.win_rate, tr.other.win_rate], backgroundColor: ["rgba(217,70,239,.7)", "rgba(56,189,248,.7)", "rgba(121,135,158,.7)"] }],
      },
      options: o2,
    });
    const drawTable = () => {
      const q = ui.raceQuery.trim().toLowerCase();
      const rows = r.rows.filter(
        (x) =>
          (ui.raceGroup === "all" || (ui.raceGroup === "modpet" ? x.winner_group === "modpet" : x.winner_group !== "modpet")) &&
          (!q || x.first.title.toLowerCase().includes(q) || x.first.author.toLowerCase().includes(q) || x.winner.author.toLowerCase().includes(q))
      );
      mountSortableTable(body.querySelector("#raceTable"), {
        rows,
        sortKey: "when",
        cols: [
          { key: "when", label: "Date", sort: (x) => x.winner.created_ms, render: (x) => `<span class="mono muted">${x.winner.day}</span>` },
          { key: "story", label: "Story", sort: false, render: (x) => postCell(x.first) },
          { key: "first", label: "Posted first", sort: (x) => x.first.author, render: (x) => `${authorHtml(x.first.author, x.first.tier)}<div class="mono muted" style="font-size:10.5px">${fmtInt(x.first.peak_score)} pts</div>` },
          { key: "winner", label: "Stickied copy", sort: (x) => x.winner.author, render: (x) => `${authorHtml(x.winner.author, x.winner.tier)}<div class="mono muted" style="font-size:10.5px"><span class="post-link" data-post-id="${x.winner.id}" data-post-uuid="${esc(x.winner.uuid)}" data-post-month="${x.winner.month}">${fmtInt(x.winner.peak_score)} pts ↗</span></div>` },
          { key: "delay_min", label: "Posted later by", num: true, render: (x) => fmtHours(x.delay_min / 60) },
          { key: "n_posters", label: "Posters", num: true, render: (x) => x.n_posters },
        ],
        empty: "No matching stories.",
      });
    };
    bindSeg(body, "raceGrp", (k) => {
      ui.raceGroup = k;
      drawTable();
    });
    body.querySelector("#raceSearch").addEventListener("input", (e) => {
      ui.raceQuery = e.target.value;
      drawTable();
    });
    drawTable();
  }

  function renderLedger(body, D) {
    const c = D.concentration;
    body.innerHTML = `
      <div class="grid-4" style="margin-bottom:12px">
        ${kpi("Modpet accounts", fmtInt(c.modpets), "sticky favorites (see legend)", "var(--violet)")}
        ${kpi("Share of stickies", `${c.modpet_share}%`, `while writing ${c.modpet_post_share}% of posts`, "var(--violet)")}
        ${kpi("Site sticky rate", `${D.site_sticky_rate}%`, "of all posts observed stickied")}
        ${kpi("Users ever stickied", fmtInt(c.sticky_authors), `top 10 hold ${c.top10}% of stickies`)}
      </div>
      ${callout(
        `<b>Reading the ledger.</b> "× site" is the user's sticky rate divided by the site-wide rate. "Picked at" is the median hours from posting to the first sticky sighting (±1h). "Reposts → won" counts stories others posted first; "won" means their copy got the sticky while the original was still up. "Passed over" counts the reverse: they posted first and someone else's repost got the sticky.`
      )}
      <label class="toggle-pill" style="margin-bottom:8px;display:inline-flex"><input type="checkbox" id="ledgerOnly" ${ui.ledgerModpetsOnly ? "checked" : ""}/> <span>Modpets only</span></label>
      <div id="ledgerTable"></div>
    `;
    const draw = () => {
      const rows = D.ledger.filter((r) => !ui.ledgerModpetsOnly || r.tier === "modpet" || (r.tags || []).includes("modpet"));
      mountSortableTable(body.querySelector("#ledgerTable"), {
        rows,
        sortKey: "stickies",
        cols: [
          { key: "author", label: "User", render: (r) => authorHtml(r.author, r.tier, r) },
          { key: "end_state", label: "Status", sort: false, render: (r) => endStateBadge(r.end_state) },
          { key: "posts", label: "Posts", num: true, render: (r) => fmtInt(r.posts) },
          { key: "stickies", label: "Stickies", num: true, render: (r) => `<span style="color:var(--amber);font-weight:600">${fmtInt(r.stickies)}</span>` },
          { key: "sticky_pct", label: "Sticky %", num: true, render: (r) => `${r.sticky_pct}%` },
          { key: "rate_x_site", label: "× site", num: true, render: (r) => (r.rate_x_site >= 3 ? `<span class="sig-pill sig-power">${r.rate_x_site}×</span>` : `${r.rate_x_site}×`) },
          { key: "med_ttl_h", label: "Picked at", num: true, render: (r) => fmtHours(r.med_ttl_h) },
          { key: "later_attempts", label: "Reposts", num: true, render: (r) => fmtInt(r.later_attempts) },
          { key: "later_wins", label: "→ won", num: true, render: (r) => (r.later_wins ? `<b>${fmtInt(r.later_wins)}</b> <span class="muted">(${((100 * r.later_wins) / Math.max(1, r.later_attempts)).toFixed(1)}%)</span>` : "0") },
          { key: "passed_over", label: "Passed over", num: true, render: (r) => fmtInt(r.passed_over) },
          { key: "costicky_max", label: "Max pinned at once", num: true, title: "Most of this user's posts observed stickied at the same moment", render: (r) => r.costicky_max || "—" },
        ],
      });
    };
    body.querySelector("#ledgerOnly").addEventListener("change", (e) => {
      ui.ledgerModpetsOnly = e.target.checked;
      draw();
    });
    draw();
  }

  function renderConcentration(body, D) {
    const c = D.concentration;
    const w = D.weekly_hhi;
    body.innerHTML = `
      <div class="grid-4" style="margin-bottom:12px">
        ${kpi("#1 account", `${c.top1}%`, "of all observed stickies")}
        ${kpi("Top 5", `${c.top5}%`)}
        ${kpi("Top 25", `${c.top25}%`)}
        ${kpi("Modpets", `${c.modpet_share}%`, `${c.modpets} accounts`, "var(--violet)")}
      </div>
      <div class="kpi-label" style="margin-bottom:6px">Weekly share of stickies going to modpets, and to the week's single top account</div>
      <div class="chart-box"><canvas id="stConcChart"></canvas></div>
      <div class="muted" style="font-size:11.5px;margin-top:8px">Weeks run Monday–Sunday UTC and are grouped by first sticky sighting. HHI (0–1, higher = more concentrated) is shown in the tooltip.</div>
      <div class="grid-2" style="margin-top:14px;align-items:start">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Week by week</div>
          <div id="stConcWeeks"></div>
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Biggest sticky receivers (share of all observed stickies)</div>
          <div id="stConcTop"></div>
        </div>
      </div>
    `;
    mountSortableTable(body.querySelector("#stConcWeeks"), {
      cols: [
        { key: "week", label: "Week", render: (x) => `<span class="mono">${x.week}</span>` },
        { key: "stickies", label: "Stickies", num: true, render: (x) => fmtInt(x.stickies) },
        { key: "authors", label: "Accounts", num: true, render: (x) => fmtInt(x.authors) },
        { key: "top_author", label: "Top account", render: (x) => authorHtml(x.top_author, "") },
        { key: "top_share", label: "Top share", num: true, render: (x) => `${x.top_share}%` },
        { key: "modpet_share", label: "Modpets", num: true, render: (x) => `<span style="color:var(--violet)">${x.modpet_share}%</span>` },
        { key: "hhi", label: "HHI", num: true, render: (x) => x.hhi },
      ],
      rows: [...w].reverse(),
      sortKey: "week",
      pageSize: 16,
    });
    const totSt = Math.max(1, w.reduce((s, x) => s + x.stickies, 0));
    mountSortableTable(body.querySelector("#stConcTop"), {
      cols: [
        { key: "author", label: "User", render: (r) => authorHtml(r.author, r.tier, r) },
        { key: "stickies", label: "Stickies", num: true, render: (r) => `<span style="color:var(--amber);font-weight:600">${fmtInt(r.stickies)}</span>` },
        { key: "share", label: "Share", num: true, sort: (r) => r.stickies, render: (r) => `${((100 * r.stickies) / totSt).toFixed(1)}%` },
        { key: "sticky_pct", label: "Of own posts", num: true, render: (r) => `${r.sticky_pct}%` },
        { key: "rate_x_site", label: "× site", num: true, render: (r) => `${r.rate_x_site}×` },
      ],
      rows: D.ledger || [],
      sortKey: "stickies",
      pageSize: 16,
    });
    const o = chartOpts();
    o.scales.y.ticks.callback = (v) => `${v}%`;
    o.plugins.tooltip.callbacks = {
      afterBody: (items) => {
        const x = w[items[0].dataIndex];
        return `${x.stickies} stickies · ${x.authors} authors · HHI ${x.hhi} · top: ${x.top_author}`;
      },
    };
    renderChart("stConcChart", {
      type: "line",
      data: {
        labels: w.map((x) => x.week),
        datasets: [
          { label: "Modpet share", data: w.map((x) => x.modpet_share), borderColor: "#e879f9", backgroundColor: "rgba(232,121,249,.12)", fill: true, tension: 0.25 },
          { label: "Top single account", data: w.map((x) => x.top_share), borderColor: "#f59e0b", tension: 0.25 },
        ],
      },
      options: o,
    });
  }

  return { render, getSubtabs: st.getSubtabs, getActiveSubtab: st.getActiveSubtab, setSubtab: st.setSubtab };
}
