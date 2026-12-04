// Executive Overview: Grand Corpus Totals, Span Selector, Daily Comments & Score Decay, and Cross-Archetype Highlights

import {
  authorHtml,
  clockStripHtml,
  endStateBadge,
  esc,
  fmtInt,
  tzPill,
  weekStripHtml,
} from "../api.js";
import {
  heatmapHtml,
  renderSpanDailyChart,
  renderWeeklyHHIChart,
} from "../charts.js";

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

    const bc = ctx.manifest.totals.badge_counts || ctx.manifest.totals.tier_counts || {};
    const hl = ctx.manifest.overview_highlights || {};
    const globalHeatmap = ctx.manifest.global_heatmap || [];
    const ss = ctx.manifest.shift_summary || {};
    const monopolists = ctx.manifest.top_sticky_monopolists || [];
    const hhiVals = (ctx.manifest.weekly_hhi || []).map((x) => (x.hhi <= 1 ? Math.round(x.hhi * 10000) : Math.round(x.hhi)));
    const meanHhi = hhiVals.length ? Math.round(hhiVals.reduce((a, x) => a + x, 0) / hhiVals.length) : "—";
    const peakHhi = hhiVals.length ? Math.max(...hhiVals) : "—";

    const burners = (hl.top_burners || []).filter((a) => a.last_day >= from && a.first_day <= to);
    const topBots = hl.top_bots || [];
    const topModpets = hl.top_modpets || [];
    const topXHandles = hl.top_x_handles || [];

    el.innerHTML = `
      <!-- Span KPI Strip -->
      <div class="grid-6" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Span Comments</div><div class="kpi-val">${fmtInt(totCmts)}</div><div class="kpi-note">${fmtInt(Math.round(totCmts / Math.max(1, days.length)))} / day</div></div>
        <div class="kpi-tile"><div class="kpi-label">Span Posts</div><div class="kpi-val">${fmtInt(totPosts)}</div><div class="kpi-note">${fmtInt(Math.round(totPosts / Math.max(1, days.length)))} / day</div></div>
        <div class="kpi-tile"><div class="kpi-label">Avg Post Score</div><div class="kpi-val" style="color:var(--amber)">${avgPostScore}</div><div class="kpi-note">Jun 107.8 → Dec 80.1</div></div>
        <div class="kpi-tile"><div class="kpi-label">Real Stickies</div><div class="kpi-val">${fmtInt(totStickies)}</div><div class="kpi-note">${(totStickies / Math.max(1, days.length)).toFixed(1)} / day</div></div>
        <div class="kpi-tile"><div class="kpi-label">Removals / Nukes</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(totRems)}</div><div class="kpi-note">${fmtInt(totNukes)} nuked</div></div>
        <div class="kpi-tile">
          <div class="kpi-label">Flagged Archetypes</div>
          <div class="kpi-val" style="font-size:12px;margin-top:5px;display:flex;gap:4px;flex-wrap:wrap">
            <span class="pill pill-power">${bc.power || 0} power</span>
            <span class="pill pill-modpet">${bc.modpet || 0} modpet</span>
            <span class="pill pill-shadow">${bc.shadow || 0} shadow</span>
            <span class="pill pill-manip">${bc.manip || 0} manip</span>
            <span class="pill pill-bot">${bc.bot || 0} bot</span>
            <span class="pill pill-shill">${bc.shill || 0} shill</span>
            <span class="pill pill-burner">${bc.burner || 0} burner</span>
            <span class="pill pill-troll">${bc.troll || 0} troll</span>
          </div>
          <div class="kpi-note">${bc.mod || 24} authoritative mods</div>
        </div>
      </div>

      <!-- Daily Comments & Post Score Chart -->
      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Daily Comments, Post Score, Removals &amp; Nukes (${from} → ${to})</div>
            <div class="card-sub">Includes OLS linear trendline + daily removals/nukes overlay. Amber bars mark Election Week (Nov 2–6). Click any day bar to open its dossier.</div>
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn btn-sm" id="ovGoVitalityBtn">Macro Trends →</button>
            <button class="btn btn-sm" id="ovGoDailyBtn">Timespan Explorer →</button>
          </div>
        </div>
        <div class="chart-box"><canvas id="ovDailyChart"></canvas></div>
      </div>

      <!-- 3-Column High-Signal Snapshot: Bots, Modpets, X (@handles) -->
      <div class="grid-3" style="margin-bottom:14px">
        <div class="card">
          <div class="card-head">
            <div class="card-title">Highest Bot Signals</div>
            <button class="btn btn-sm" id="ovGoBotsBtn">Bots &amp; Shills →</button>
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
            <div class="card-title">Top Modpets (VIPs)</div>
            <button class="btn btn-sm" id="ovGoModsBtn">User Directory →</button>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Author</th><th class="num">Stickies</th><th class="num">Rate</th><th class="num">Lift</th></tr></thead>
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
            <button class="btn btn-sm" id="ovGoDomainsBtn">Domains &amp; X →</button>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>@Handle</th><th class="num">Posts</th><th class="num">Stickies</th><th class="num">Top Pusher</th></tr></thead>
            <tbody>
              ${topXHandles
                .map(
                  (x) => `<tr>
                    <td class="mono"><a href="https://x.com/${encodeURIComponent(x.handle)}" target="_blank" rel="noopener">@${esc(x.handle)}</a></td>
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

      <!-- Shift Heatmap, Weekly HHI & Top 25 Sticky Monopolists -->
      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Mod Shift Schedule (7×24 UTC) &amp; Sticky Concentration (HHI)</div>
            <div class="card-sub">Editorial shift patterns &amp; sticky-slot monopoly across all ${fmtInt(ctx.manifest.totals.stickies)} real stickies.</div>
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn btn-sm" id="ovGoModsRosterBtn">24 Moderators →</button>
            <button class="btn btn-sm" id="ovGoVotesBtn">Vote Irregularities →</button>
          </div>
        </div>

        <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
          Out of <b>${fmtInt(ss.unique_sticky_authors || 0)}</b> users who ever received a sticky, the <b>#1 account holds ${ss.top1_share_pct ?? "—"}%</b>, the <b>top 5 control ${ss.top5_share_pct ?? "—"}%</b>, the <b>top 10 control ${ss.top10_share_pct ?? "—"}%</b>, and the <b>top 25 control ${ss.top25_share_pct ?? "—"}%</b> of all stickies.
          Pinning peaks during <b>${esc(ss.peak_4h_utc || "—")} (${ss.peak_4h_pct ?? "—"}%)</b> — <b>${ss.peak_to_quiet_ratio ?? "—"}×</b> higher than overnight <b>${esc(ss.quiet_4h_utc || "—")} (${ss.quiet_4h_pct ?? "—"}%)</b>.
          Weekday avg: <b>${ss.weekday_avg_stickies ?? "—"}</b> vs Weekend avg: <b>${ss.weekend_avg_stickies ?? "—"}</b> · Weekly HHI (0–10,000): avg <b>${meanHhi}</b>, peak <b>${peakHhi}</b>.
        </div>

        <div class="grid-2" style="margin-bottom:14px">
          <div>
            <div class="kpi-label" style="margin-bottom:6px">All-Time Sticky Placement Heatmap (7×24 UTC)</div>
            ${heatmapHtml(globalHeatmap)}
          </div>
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Weekly Sticky-Author Concentration (HHI)</div>
            <div class="chart-box-sm"><canvas id="ovHhiChart"></canvas></div>
          </div>
        </div>

        <div class="kpi-label" style="margin-bottom:6px">Top 25 Sticky Monopolists (Control ${ss.top25_share_pct ?? "—"}% of All Stickies)</div>
        <div class="table-wrap" style="max-height:310px;overflow-y:auto"><table class="data">
          <thead><tr><th>#</th><th>User</th><th>Est. TZ</th><th class="num">Stickies ↓</th><th class="num">Site Share</th></tr></thead>
          <tbody>
            ${monopolists
              .map(
                (m, idx) => `<tr>
                  <td class="mono muted">${idx + 1}</td>
                  <td>${authorHtml(m.author, m.tier)}</td>
                  <td>${tzPill(m.tz)}</td>
                  <td class="num"><span style="color:var(--amber);font-weight:600">${fmtInt(m.stickies)}</span></td>
                  <td class="num mono">${m.share_pct}%</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table></div>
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
                  <td>${endStateBadge(a.end_state, a.gone_days)}</td>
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

    renderSpanDailyChart("ovDailyChart", days, (clickedDay) => nav.openDay(clickedDay));
    renderWeeklyHHIChart("ovHhiChart", ctx.manifest.weekly_hhi || []);

    el.querySelector("#ovGoVitalityBtn").addEventListener("click", () => nav.go("vitality"));
    el.querySelector("#ovGoDailyBtn").addEventListener("click", () => nav.openDay(to));
    el.querySelector("#ovGoBurnersBtn").addEventListener("click", () => nav.go("burners"));
    el.querySelector("#ovGoBotsBtn").addEventListener("click", () => nav.go("bots"));
    el.querySelector("#ovGoModsBtn").addEventListener("click", () => nav.openUsersSubtab("modpet"));
    el.querySelector("#ovGoModsRosterBtn").addEventListener("click", () => nav.openUsersSubtab("mods"));
    el.querySelector("#ovGoDomainsBtn").addEventListener("click", () => nav.go("domains"));
    el.querySelector("#ovGoVotesBtn").addEventListener("click", () => nav.go("votes"));
  }

  return { render };
}
