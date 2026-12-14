// Executive Overview: Grand Corpus Totals, Span Selector, Daily Comments & Score Decay, and Cross-Archetype Highlights

import {
  authorHtml,
  clockStripHtml,
  endStateBadge,
  esc,
  fmtInt,
  weekStripHtml,
  xHandleHtml,
} from "../api.js";
import { renderSpanDailyChart } from "../charts.js";

import { copyLinkBtn } from "./_ui.js";

function findingTile({ kicker, big, bigColor, line, note, go, goLabel }) {
  const hash = go ? `#/${go.replace(":", "/")}` : "";
  return `<div class="finding">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
      <div class="finding-kicker">${kicker}</div>
      ${hash ? copyLinkBtn(hash, `Copy link to ${goLabel || kicker}`) : ""}
    </div>
    <div class="finding-big" style="color:${bigColor || "var(--ink)"}">${big}</div>
    <div class="finding-line">${line}</div>
    ${note ? `<div class="finding-note">${note}</div>` : ""}
    ${go ? `<button class="btn btn-sm finding-go" data-go="${go}">${goLabel} →</button>` : ""}
  </div>`;
}

export function createOverviewView(ctx, nav) {
  const allDays = ctx.manifest.calendar;

  function render(el) {
    const from = ctx.span.from;
    const to = ctx.span.to;
    const days = allDays.filter((d) => d.day >= from && d.day <= to);
    const totPosts = days.reduce((s, d) => s + d.posts, 0);
    const totCmts = days.reduce((s, d) => s + d.comments, 0);
    const totStickies = days.reduce((s, d) => s + d.stickies, 0);
    const totRems = days.reduce((s, d) => s + d.removals, 0);
    const totNukes = days.reduce((s, d) => s + d.nukes, 0);
    const avgPostScore = days.length
      ? (days.reduce((s, d) => s + d.avg_post_score * d.posts, 0) / Math.max(1, totPosts)).toFixed(1)
      : "—";

    const hl = ctx.manifest.overview_highlights || {};
    const H = ctx.manifest.headlines || {};
    const ro = H.race_outcome || {};
    const tr = H.race_tier_rates || {};
    const pm = H.post_mix || {};
    // Avg post score: first full month vs latest full month (computed, not hardcoded)
    const months = ctx.manifest.months || [];
    const monthAvg = (ym) => {
      const md = allDays.filter((d) => d.day.startsWith(ym));
      const p = md.reduce((s, d) => s + d.posts, 0);
      return p ? (md.reduce((s, d) => s + d.avg_post_score * d.posts, 0) / p).toFixed(1) : "—";
    };
    const scoreTrend = months.length >= 3 ? `${months[1].slice(5)}/${months[1].slice(2, 4)} ${monthAvg(months[1])} → ${months[months.length - 2].slice(5)}/${months[months.length - 2].slice(2, 4)} ${monthAvg(months[months.length - 2])}` : "";

    const burners = (hl.top_burners || []).filter((a) => a.last_day >= from && a.first_day <= to);
    const topBots = hl.top_bots || [];
    const topModpets = hl.top_modpets || [];
    const topXHandles = hl.top_x_handles || [];

    el.innerHTML = `
      <!-- Span KPI Strip -->
      <div class="grid-5" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Span Comments</div><div class="kpi-val">${fmtInt(totCmts)}</div><div class="kpi-note">${fmtInt(Math.round(totCmts / Math.max(1, days.length)))} / day</div></div>
        <div class="kpi-tile"><div class="kpi-label">Span Posts</div><div class="kpi-val">${fmtInt(totPosts)}</div><div class="kpi-note">${fmtInt(Math.round(totPosts / Math.max(1, days.length)))} / day</div></div>
        <div class="kpi-tile"><div class="kpi-label">Avg Post Score</div><div class="kpi-val" style="color:var(--amber)">${avgPostScore}</div><div class="kpi-note">${esc(scoreTrend)}</div></div>
        <div class="kpi-tile"><div class="kpi-label">Observed Stickies</div><div class="kpi-val">${fmtInt(totStickies)}</div><div class="kpi-note">${(totStickies / Math.max(1, days.length)).toFixed(1)} / day · a lower bound</div></div>
        <div class="kpi-tile"><div class="kpi-label">Removals / Nukes</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(totRems)}</div><div class="kpi-note">${fmtInt(totNukes)} nuked</div></div>
      </div>

      <!-- Daily Comments & Post Score Chart -->
      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Daily Comments, Post Score, Removals &amp; Nukes (${from} → ${to})</div>
            <div class="card-sub">Dashed lines are linear trends for comments (white) and avg post score (amber), plus daily removals/nukes overlay. Amber bars mark Election Week (Nov 2–6). Click any day bar to open its dossier.</div>
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn btn-sm" id="ovGoVitalityBtn">Macro Trends →</button>
            <button class="btn btn-sm" id="ovGoDailyBtn">Timespan Explorer →</button>
          </div>
        </div>
        <div class="chart-box"><canvas id="ovDailyChart"></canvas></div>
      </div>

      <!-- Key Findings: each backed by a dedicated evidence view -->
      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Key Findings</div>
            <div class="card-sub">Each rests on fields the scrape captures reliably: exact timestamps, text, threading, removal status, and medians over many hourly snapshots.</div>
          </div>
        </div>
        <div class="finding-grid">
          ${findingTile({
            kicker: "Value of a sticky",
            big: H.sticky_multiplier ? `${H.sticky_multiplier}×` : "—",
            bigColor: "var(--amber)",
            line: `Posts still small at first sight reach a median <b>${fmtInt(H.sticky_med12)}</b> points at 12h if stickied, vs <b>${fmtInt(H.never_med12)}</b> if never stickied.`,
            note: `Median score just before the first sticky sighting: ${H.median_score_before_sticky ?? "—"}. Mods pick from /new; the sticky makes the score.`,
            go: "sticky:value",
            goLabel: "Value of a Sticky",
          })}
          ${findingTile({
            kicker: "Modpets",
            big: `${H.modpet_share ?? "—"}%`,
            bigColor: "var(--violet)",
            line: `of all observed stickies went to <b>${H.modpets ?? "—"}</b> modpet accounts, who wrote <b>${H.modpet_post_share ?? "—"}%</b> of posts.`,
            note: "Sticky counts are lower bounds; labeling misses are spread across all users, not concentrated on modpets.",
            go: "sticky:ledger",
            goLabel: "Modpet Ledger",
          })}
          ${findingTile({
            kicker: "Repost races",
            big: `${tr.modpet?.win_rate ?? "—"}% <span class="finding-vs">vs ${tr.other?.win_rate ?? "—"}%</span>`,
            bigColor: "var(--violet)",
            line: `When a modpet reposts a story someone else posted first, their copy gets the sticky ${tr.modpet?.win_rate ?? "—"}% of the time vs ${tr.other?.win_rate ?? "—"}% for other reposters.`,
            note: `Across ${fmtInt(H.races_with_sticky)} contested stories that got a sticky, it went to a later repost ${fmtInt(ro.later_won)} times and the original ${fmtInt(ro.first_won)} times.`,
            go: "sticky:races",
            goLabel: "Repost Races",
          })}
          ${findingTile({
            kicker: "Where posts come from",
            big: `${pm.pct?.x ?? "—"}%`,
            bigColor: "var(--cyan)",
            line: `of all posts are just a link to a tweet. Another <b>${pm.pct?.image ?? "—"}%</b> are image uploads; only <b>${pm.pct?.text ?? "—"}%</b> are text posts.`,
            note: `Stickies skew harder: ${pm.sticky_pct?.x ?? "—"}% are tweets and ${pm.sticky_pct?.image ?? "—"}% images, while text posts almost never get one (${pm.sticky_pct?.text ?? "—"}% of stickies).`,
            go: "domains:x_handles",
            goLabel: "X @Handles",
          })}
          ${findingTile({
            kicker: "Who posts",
            big: `${pm.top50_share ?? "—"}%`,
            bigColor: "var(--amber)",
            line: `of all posts come from just <b>50</b> accounts, out of ${fmtInt(pm.posters)} who ever posted. The top 10 alone write <b>${pm.top50_share != null ? pm.top10_share : "—"}%</b>.`,
            note: `${pm.top50_flagged ?? "—"} of those 50 are flagged modpet, bot, shill, troll or burner.`,
            go: "authors:all",
            goLabel: "User Directory",
          })}
        </div>
      </div>

      <!-- Emerging now (same rule as Narrative Pulse > Emerging) -->
      ${
        (H.emerging?.terms || []).length
          ? `<div class="card" style="margin-bottom:14px">
              <div class="card-head">
                <div>
                  <div class="card-title">Emerging Now: ${esc(H.emerging.from)} → ${esc(H.emerging.to)}</div>
                  <div class="card-sub">Stories and topics rising in the last 14 days against the 8 weeks before, ranked by how unusual the rise is.</div>
                </div>
                <a class="btn btn-sm" href="#/narratives/Emerging">Narrative Pulse →</a>
              </div>
              <div class="emerg-grid">
                ${H.emerging.terms
                  .map(
                    (t, i) => `<a class="emerg-item" href="#/narratives/Emerging?selectedTerm=${encodeURIComponent(t.term)}">
                      <span class="emerg-rank mono">${i + 1}</span>
                      <span class="emerg-name">${esc(t.term)}<span class="emerg-cat">${esc(t.category)}</span></span>
                      <span class="emerg-surge mono">${t.surge}×</span>
                      <span class="emerg-n mono" title="mentions in the last 14 days">${fmtInt(t.recent)}</span>
                    </a>`
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      <!-- 3-Column High-Signal Snapshot: Bots, Modpets, X (@handles) -->
      <div class="grid-3" style="margin-bottom:14px">
        <div class="card">
          <div class="card-head">
            <div class="card-title">Highest Bot Signals</div>
            <button class="btn btn-sm" id="ovGoBotsBtn">Bot Signals →</button>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Author</th><th class="num">Bot</th><th>24h</th><th class="num">Gap</th></tr></thead>
            <tbody>
              ${topBots
                .map(
                  (a) => `<tr>
                    <td>${authorHtml(a.author, a.tier)}</td>
                    <td class="num"><span class="sig-pill sig-bot">${a.bot_score}</span></td>
                    <td>${clockStripHtml(a.hours_24)}</td>
                    <td class="num">${a.sleep_gap}h</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">Top Modpets</div>
            <button class="btn btn-sm" id="ovGoModsBtn">Modpet Ledger →</button>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Author</th><th class="num">Stickies</th><th class="num">Sticky Rate</th><th class="num">Lift</th></tr></thead>
            <tbody>
              ${topModpets
                .map(
                  (a) => `<tr>
                    <td>${authorHtml(a.author, a.tier)}</td>
                    <td class="num">${fmtInt(a.stickies)}</td>
                    <td class="num">${a.sticky_pct}%</td>
                    <td class="num">${a.lift ? `<span class="sig-pill sig-power">${a.lift}x</span>` : "—"}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">Top Amplified X (@)</div>
            <button class="btn btn-sm" id="ovGoDomainsBtn">X @Handles →</button>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>@Handle</th><th class="num">Posts</th><th class="num">Stickies</th><th class="num">Top Pusher</th></tr></thead>
            <tbody>
              ${topXHandles
                .map(
                  (x) => `<tr>
                    <td class="mono">${xHandleHtml(x.handle)}</td>
                    <td class="num">${fmtInt(x.posts)}</td>
                    <td class="num">${fmtInt(x.stickies)}</td>
                    <td class="num muted">${x.top_author_pct}%</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table></div>
        </div>
      </div>

      <!-- Recent & Consequential Burners & Walkaways (secondary) -->
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Burners &amp; Walkaways — Recent Inactive &amp; Banned Users</div>
            <div class="card-sub">Ranked by recency × volume. Separates <b>banned/wiped</b>, <b>auto-muzzled</b>, and <b>silent</b> accounts.</div>
          </div>
          <button class="btn btn-sm" id="ovGoBurnersBtn">All Burners &amp; Walkaways →</button>
        </div>
        <div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>Author</th>
              <th>Outcome</th>
              <th>Weekly Lifecycle</th>
              <th class="num">Window</th>
              <th class="num">Actions</th>
              <th class="num">Act/Day</th>
              <th class="num">Rem %</th>
              <th>Forensic Note</th>
            </tr>
          </thead>
          <tbody>
            ${burners
              .map(
                (a) => `<tr>
                  <td>${authorHtml(a.author, a.tier, a)}</td>
                  <td>${endStateBadge(a.end_state, a.gone_days, a.gone_hours)}</td>
                  <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
                  <td class="num muted">${a.first_day.slice(5)} → ${a.last_day.slice(5)}</td>
                  <td class="num">${fmtInt(a.posts + a.comments)}</td>
                  <td class="num">${a.actions_per_day}</td>
                  <td class="num">${a.rem_rate >= 12 ? `<span style="color:var(--rose)">${a.rem_rate}%</span>` : a.rem_rate + "%"}</td>
                  <td class="muted" style="font-size:11.5px">${esc((a.burner_reasons || [])[0] || "")}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table></div>
      </div>
    `;

    renderSpanDailyChart("ovDailyChart", days, (clickedDay) => nav.openDay(clickedDay), ctx.manifest.spike_notes);

    el.querySelector("#ovGoVitalityBtn").addEventListener("click", () => nav.go("vitality"));
    el.querySelector("#ovGoDailyBtn").addEventListener("click", () => nav.openDay(to));
    el.querySelector("#ovGoBurnersBtn").addEventListener("click", () => nav.go("burners", "all"));
    el.querySelector("#ovGoBotsBtn").addEventListener("click", () => nav.go("bots", "bots"));
    el.querySelector("#ovGoModsBtn").addEventListener("click", () => nav.go("sticky", "ledger"));
    el.querySelector("#ovGoDomainsBtn").addEventListener("click", () => nav.go("domains", "x_handles"));
  }

  return { render };
}
