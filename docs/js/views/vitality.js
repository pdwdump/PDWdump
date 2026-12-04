// Platform Vitality & Longitudinal Trends — broken into 3 clean subtabs (expanded in Sidebar!)

import { authorHtml, endStateBadge, esc, fmtInt } from "../api.js";
import {
  linearRegression,
  renderChurnChart,
  renderScoreDecayChart,
  renderVitalityVolumeChart,
} from "../charts.js";

const TABS = [
  { key: "volume", label: "Volume & Users" },
  { key: "scores", label: "Score Trajectory" },
  { key: "turnover", label: "Participant Turnover" },
];

export function createVitalityView(ctx, nav) {
  const weeks = ctx.manifest.vitality_weekly || [];
  const fullWeeks = weeks.filter((w) => w.days_covered >= 6);
  const churnWeeks = weeks.filter((w) => w.days_covered >= 5).slice(1, -1);

  const state = {
    tab: "volume", // volume | scores | turnover
    selectedTurnoverWeek: churnWeeks[churnWeeks.length - 1]?.week || weeks[0]?.week || "",
  };
  let container = null;

  function getSubtabs() { return TABS; }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) { state.tab = key; if (container) render(container); }

  function renderTurnoverDetail(wrap) {
    const w = weeks.find((x) => x.week === state.selectedTurnoverWeek) || churnWeeks[churnWeeks.length - 1];
    if (!wrap || !w) return;
    const net = (w.new_authors || 0) - (w.departed_authors || 0);
    const wIdx = churnWeeks.findIndex((cw) => cw.week === w.week);
    const hasPrev = wIdx > 0;
    const hasNext = wIdx >= 0 && wIdx < churnWeeks.length - 1;
    wrap.innerHTML = `
      <div class="card" style="margin-top:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Participant Turnover Breakdown — ${esc(w.week)} (${esc(w.start_day)})</div>
            <div class="card-sub">Click any bar in the Turnover chart above or step through weeks below.</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <button class="btn btn-sm" id="vitPrevWk" ${hasPrev ? "" : "disabled"} title="Previous week">←</button>
            <select id="vitTurnoverSelect" class="input">
              ${churnWeeks
                .map(
                  (cw) => `<option value="${cw.week}" ${cw.week === w.week ? "selected" : ""}>${cw.week} (${cw.start_day}) · +${cw.new_authors} / -${cw.departed_authors}</option>`
                )
                .join("")}
            </select>
            <button class="btn btn-sm" id="vitNextWk" ${hasNext ? "" : "disabled"} title="Next week">→</button>
            <button class="btn btn-sm" id="vitGoBurners">Burners &amp; Walkaways →</button>
          </div>
        </div>

        <div class="grid-5" style="margin-bottom:12px">
          <div class="kpi-tile"><div class="kpi-label">New Arrivals</div><div class="kpi-val" style="color:var(--emerald)">+${fmtInt(w.new_authors)}</div></div>
          <div class="kpi-tile"><div class="kpi-label">Departed Total</div><div class="kpi-val" style="color:var(--rose)">-${fmtInt(w.departed_authors)}</div><div class="kpi-note">net ${net >= 0 ? "+" : ""}${fmtInt(net)}</div></div>
          <div class="kpi-tile"><div class="kpi-label">Departed: Banned</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(w.departed_banned || 0)}</div></div>
          <div class="kpi-tile"><div class="kpi-label">Departed: Muzzled</div><div class="kpi-val" style="color:var(--orange)">${fmtInt(w.departed_muzzled || 0)}</div></div>
          <div class="kpi-tile"><div class="kpi-label">Departed: Silent</div><div class="kpi-val">${fmtInt(w.departed_silent || 0)}</div></div>
        </div>

        <div class="grid-2">
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Top New Arrivals in ${esc(w.week)}</div>
            <div class="table-wrap"><table class="data">
              <thead><tr><th>User</th><th>Status</th><th class="num">Posts</th><th class="num">Cmts</th><th>Age</th></tr></thead>
              <tbody>
                ${(w.new_top || [])
                  .map(
                    (a) => `<tr>
                      <td>${authorHtml(a.author, a.tier)}</td>
                      <td>${endStateBadge(a.end_state, 0)}</td>
                      <td class="num">${fmtInt(a.posts)}</td>
                      <td class="num">${fmtInt(a.comments)}</td>
                      <td class="mono muted">${esc(a.joined || "—")}</td>
                    </tr>`
                  )
                  .join("") || '<tr><td colspan="5" class="muted">No arrivals recorded.</td></tr>'}
              </tbody>
            </table></div>
          </div>

          <div>
            <div class="kpi-label" style="margin-bottom:6px">Top Departed Users in ${esc(w.week)}</div>
            <div class="table-wrap"><table class="data">
              <thead><tr><th>User</th><th>Outcome</th><th class="num">Posts</th><th class="num">Cmts</th><th class="num">Nuked</th></tr></thead>
              <tbody>
                ${(w.departed_top || [])
                  .map(
                    (a) => `<tr>
                      <td>${authorHtml(a.author, a.tier)}</td>
                      <td>${endStateBadge(a.end_state, 0)}</td>
                      <td class="num">${fmtInt(a.posts)}</td>
                      <td class="num">${fmtInt(a.comments)}</td>
                      <td class="num">${a.nuked ? `<span style="color:var(--rose)">${fmtInt(a.nuked)}</span>` : "0"}</td>
                    </tr>`
                  )
                  .join("") || '<tr><td colspan="5" class="muted">No departures recorded.</td></tr>'}
              </tbody>
            </table></div>
          </div>
        </div>
      </div>
    `;

    wrap.querySelector("#vitPrevWk").addEventListener("click", () => {
      if (hasPrev) {
        state.selectedTurnoverWeek = churnWeeks[wIdx - 1].week;
        renderTurnoverDetail(wrap);
      }
    });
    wrap.querySelector("#vitNextWk").addEventListener("click", () => {
      if (hasNext) {
        state.selectedTurnoverWeek = churnWeeks[wIdx + 1].week;
        renderTurnoverDetail(wrap);
      }
    });
    wrap.querySelector("#vitTurnoverSelect").addEventListener("change", (e) => {
      state.selectedTurnoverWeek = e.target.value;
      renderTurnoverDetail(wrap);
    });
    wrap.querySelector("#vitGoBurners").addEventListener("click", () => nav?.go?.("burners"));
  }

  function render(el) {
    container = el;
    const spanWeeks = weeks.filter((w) => ctx.weekInSpan(w.start_day));
    const spanFullWeeks = spanWeeks.filter((w) => w.days_covered >= 6);
    const activeFull = spanFullWeeks.length ? spanFullWeeks : spanWeeks.length ? spanWeeks : fullWeeks;

    const earlyPeak = activeFull.slice(0, 8).reduce((best, w) => (w.comments > best.comments ? w : best), activeFull[0]);
    const electionWk = activeFull.find((w) => w.start_day >= "2026-11-01" && w.start_day <= "2026-11-04") || activeFull[0];
    const latestFullWk = activeFull[activeFull.length - 1] || weeks[weeks.length - 1];

    const cmtReg = linearRegression(activeFull.map((w) => w.comments));
    const authReg = linearRegression(activeFull.map((w) => w.active_authors));
    const scoreReg = linearRegression(activeFull.map((w) => w.avg_post_score));
    const fmtSlope = (v, unit, dec = 0) => `${v >= 0 ? "+" : ""}${dec ? v.toFixed(dec) : Math.round(v).toLocaleString("en-US")}${unit}`;

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Platform Vitality &amp; Longitudinal Trends</h1>
          <div class="view-sub">Weekly activity, participant counts, engagement averages, and ordinary least-squares trendlines.</div>
        </div>
        <div class="seg-bar" id="vitTabBar">
          ${TABS.map((t) => `<button class="seg-btn ${t.key === state.tab ? "active" : ""}" data-t="${t.key}">${t.label}</button>`).join("")}
        </div>
      </div>

      <div class="grid-5" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Early Baseline Peak</div><div class="kpi-val">${fmtInt(earlyPeak.comments)}</div><div class="kpi-note">${earlyPeak.start_day} · ${fmtInt(earlyPeak.active_authors)} users</div></div>
        <div class="kpi-tile"><div class="kpi-label">Election Week (${electionWk.week})</div><div class="kpi-val" style="color:var(--amber)">${fmtInt(electionWk.comments)}</div><div class="kpi-note">${fmtInt(electionWk.active_authors)} active users</div></div>
        <div class="kpi-tile"><div class="kpi-label">Latest Full Week</div><div class="kpi-val">${fmtInt(latestFullWk.comments)}</div><div class="kpi-note">${fmtInt(latestFullWk.active_authors)} active users</div></div>
        <div class="kpi-tile"><div class="kpi-label">Volume Slope (OLS)</div><div class="kpi-val">${fmtSlope(cmtReg.slope, "/wk")}</div><div class="kpi-note">users: ${fmtSlope(authReg.slope, "/wk")}</div></div>
        <div class="kpi-tile"><div class="kpi-label">Post Score Slope (OLS)</div><div class="kpi-val">${fmtSlope(scoreReg.slope, " pts/wk", 2)}</div><div class="kpi-note">${earlyPeak.avg_post_score} → ${latestFullWk.avg_post_score} avg pts</div></div>
      </div>

      <div id="vitTabBody"></div>
    `;

    const body = el.querySelector("#vitTabBody");
    if (state.tab === "volume") {
      body.innerHTML = `
        <div class="card" style="margin-bottom:14px">
          <div class="card-head">
            <div>
              <div class="card-title">Weekly Comment Volume &amp; Active Participants</div>
              <div class="card-sub">Full 7-day weeks with OLS linear regression overlay. Amber bar indicates midterm election week (Nov 2).</div>
            </div>
          </div>
          <div class="chart-box-lg"><canvas id="vitVolumeChart"></canvas></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">Weekly Vitality Ledger</div>
            <div class="card-sub">Full-week totals, participant counts, and average engagement metrics</div>
          </div>
          <div class="table-wrap"><table class="data">
            <thead>
              <tr><th>Week</th><th class="num">Start</th><th class="num">Posts</th><th class="num">Comments</th><th class="num">Active Users</th><th class="num">Avg Post Score</th><th class="num">Avg Sticky Score</th><th class="num">Avg Cmt Score</th><th class="num">Cmts / Post</th></tr>
            </thead>
            <tbody>
              ${activeFull
                .map(
                  (w) => `<tr style="${w.week === electionWk.week ? "background:rgba(245,158,11,0.08)" : ""}">
                    <td class="mono">${esc(w.week)} ${w.week === electionWk.week ? '<span class="sig-pill sig-power">election</span>' : ""}</td>
                    <td class="num muted">${w.start_day}</td>
                    <td class="num">${fmtInt(w.posts)}</td>
                    <td class="num">${fmtInt(w.comments)}</td>
                    <td class="num">${fmtInt(w.active_authors)}</td>
                    <td class="num">${w.avg_post_score}</td>
                    <td class="num">${w.avg_sticky_score}</td>
                    <td class="num">${w.avg_cmt_score}</td>
                    <td class="num">${w.avg_cmts_per_post}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table></div>
        </div>
      `;
      renderVitalityVolumeChart("vitVolumeChart", spanWeeks.length ? spanWeeks : weeks);
    } else if (state.tab === "scores") {
      body.innerHTML = `
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Post &amp; Comment Score Trajectory</div>
              <div class="card-sub">Weekly mean post peak score (with OLS linear regression) alongside mean comment score</div>
            </div>
            <div style="display:flex;gap:6px">
              <button class="btn btn-sm" id="vitGoPosts">Top Posts →</button>
              <button class="btn btn-sm" id="vitGoCmts">Top Comments →</button>
            </div>
          </div>
          <div class="chart-box-lg"><canvas id="vitScoreChart"></canvas></div>
        </div>
      `;
      renderScoreDecayChart("vitScoreChart", spanWeeks.length ? spanWeeks : weeks);
      body.querySelector("#vitGoPosts").addEventListener("click", () => nav?.go?.("posts"));
      body.querySelector("#vitGoCmts").addEventListener("click", () => nav?.go?.("comments"));
    } else {
      body.innerHTML = `
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Weekly Participant Turnover</div>
              <div class="card-sub">First-time seen vs last-seen users per full week · <b>click any bar</b> to inspect that week's arrivals &amp; departures below</div>
            </div>
            <button class="btn btn-sm" id="vitGoUsersInactive">Inactive Users in Directory →</button>
          </div>
          <div class="chart-box"><canvas id="vitChurnChart"></canvas></div>
        </div>
        <div id="vitTurnoverDetailWrap"></div>
      `;
      const detailWrap = body.querySelector("#vitTurnoverDetailWrap");
      renderChurnChart("vitChurnChart", spanWeeks.length ? spanWeeks : weeks, (clickedWeek) => {
        state.selectedTurnoverWeek = clickedWeek.week;
        renderTurnoverDetail(detailWrap);
        detailWrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
      renderTurnoverDetail(detailWrap);
      body.querySelector("#vitGoUsersInactive").addEventListener("click", () => nav?.go?.("authors"));
    }

    el.querySelectorAll("#vitTabBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.tab = b.dataset.t;
        nav?.syncSubtabs?.();
        render(el);
      });
    });
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
