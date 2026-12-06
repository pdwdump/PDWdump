// Macro Trends: Stacked Volume + Score Trajectory Charts, Week-over-Week Delta Arrows, and Full-Roster Participant Turnover

import { agePill, authorHtml, endStateBadge, esc, fmtInt, mountInfiniteList } from "../api.js";
import {
  linearRegression,
  renderChurnChart,
  renderScoreDecayChart,
  renderVitalityVolumeChart,
} from "../charts.js";
import { urlBind } from "./_ui.js";

const TABS = [
  { key: "volume", label: "Volume & Scores" },
  { key: "turnover", label: "Participant Turnover" },
];

function addDays(dayStr, delta) {
  const d = new Date(dayStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function deltaArrowHtml(curr, prev, isPct = false) {
  if (prev === null || prev === undefined || prev === 0) return "";
  const diff = curr - prev;
  if (Math.abs(diff) < 0.01) return `<span class="muted" style="font-size:10px;margin-left:3px">·</span>`;
  const up = diff > 0;
  const col = up ? "var(--emerald)" : "var(--rose)";
  const sym = up ? "▲" : "▼";
  const txt = isPct
    ? `${up ? "+" : ""}${((100 * diff) / Math.abs(prev)).toFixed(1)}%`
    : `${up ? "+" : ""}${Number.isInteger(curr) ? fmtInt(Math.round(diff)) : diff.toFixed(1)}`;
  return `<span style="color:${col};font-size:10px;margin-left:4px;white-space:nowrap">${sym}${txt}</span>`;
}

export function createVitalityView(ctx, nav) {
  const weeks = ctx.manifest.vitality_weekly || [];
  const fullWeeks = weeks.filter((w) => w.days_covered >= 6);
  const churnWeeks = weeks.filter((w) => w.days_covered >= 5).slice(1, -1);

  const state = {
    tab: "volume", // volume | turnover
    selectedTurnoverWeek: churnWeeks[churnWeeks.length - 1]?.week || weeks[0]?.week || "",
  };
  let container = null;

  function getSubtabs() { return TABS; }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) { state.tab = key; if (container) render(container); }

  async function renderTurnoverDetail(wrap) {
    const w = weeks.find((x) => x.week === state.selectedTurnoverWeek) || churnWeeks[churnWeeks.length - 1];
    if (!wrap || !w) return;
    const net = (w.new_authors || 0) - (w.departed_authors || 0);
    const wIdx = churnWeeks.findIndex((cw) => cw.week === w.week);
    const hasPrev = wIdx > 0;
    const hasNext = wIdx >= 0 && wIdx < churnWeeks.length - 1;

    // Ensure full authorTable (~369 KB gz) is loaded so we can show ALL profiled arrivals & departures for this week!
    if (!ctx._loaded.authorTable) {
      wrap.innerHTML = `<div class="card mono muted" style="margin-top:14px;padding:18px;text-align:center">Loading full user roster for ${esc(w.week)}…</div>`;
      await ctx.ensureAuthorTable();
    }

    const wkStart = w.start_day;
    const wkEnd = addDays(wkStart, 6);
    const arrivals = (ctx.authorTable || [])
      .filter((a) => a.first_day >= wkStart && a.first_day <= wkEnd)
      .sort((a, b) => b.posts + b.comments - (a.posts + a.comments));
    const departures = (ctx.authorTable || [])
      .filter((a) => a.last_day >= wkStart && a.last_day <= wkEnd && a.end_state !== "active")
      .sort((a, b) => b.posts + b.comments - (a.posts + a.comments));

    wrap.innerHTML = `
      <div class="card" style="margin-top:14px">
        <div class="card-head">
          <div>
            <div class="card-title">Participant Turnover Breakdown — ${esc(w.week)} (${esc(wkStart)} → ${esc(wkEnd)})</div>
            <div class="card-sub">Showing ALL ${fmtInt(arrivals.length)} profiled arrivals &amp; ${fmtInt(departures.length)} profiled departures for this week.</div>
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

        <div class="grid-5" style="margin-bottom:14px">
          <div class="kpi-tile"><div class="kpi-label">New Arrivals</div><div class="kpi-val" style="color:var(--emerald)">+${fmtInt(w.new_authors)}</div><div class="kpi-note">${fmtInt(arrivals.length)} profiled below</div></div>
          <div class="kpi-tile"><div class="kpi-label">Total Departed</div><div class="kpi-val" style="color:var(--rose)">-${fmtInt(w.departed_authors)}</div><div class="kpi-note">${fmtInt(departures.length)} profiled below</div></div>
          <div class="kpi-tile"><div class="kpi-label">Net Change</div><div class="kpi-val" style="color:${net >= 0 ? "var(--emerald)" : "var(--rose)"}">${net >= 0 ? "+" : ""}${fmtInt(net)}</div><div class="kpi-note">arrivals minus departures</div></div>
          <div class="kpi-tile"><div class="kpi-label">Banned / Muzzled</div><div class="kpi-val" style="color:var(--rose)">${fmtInt((w.departed_banned || 0) + (w.departed_muzzled || 0))}</div><div class="kpi-note">${w.departed_banned || 0} banned · ${w.departed_muzzled || 0} muzzled</div></div>
          <div class="kpi-tile"><div class="kpi-label">Silent Walkaways</div><div class="kpi-val">${fmtInt(w.departed_silent || 0)}</div><div class="kpi-note">left with clean unbanned tail</div></div>
        </div>

        <div class="grid-2">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <div class="kpi-label" style="color:var(--emerald)">All Profiled Arrivals in ${esc(w.week)} (${fmtInt(arrivals.length)})</div>
              <div id="arrStatus" class="mono muted" style="font-size:10.5px"></div>
            </div>
            <div class="table-wrap" style="max-height:460px;overflow-y:auto"><table class="data">
              <thead><tr><th>User</th><th>Status</th><th class="num">Posts</th><th class="num">Cmts</th><th>Age</th></tr></thead>
              <tbody id="arrTbody"></tbody>
            </table><div id="arrSent" class="scroll-sentinel">Load more…</div></div>
          </div>

          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <div class="kpi-label" style="color:var(--rose)">All Profiled Departures in ${esc(w.week)} (${fmtInt(departures.length)})</div>
              <div id="depStatus" class="mono muted" style="font-size:10.5px"></div>
            </div>
            <div class="table-wrap" style="max-height:460px;overflow-y:auto"><table class="data">
              <thead><tr><th>User</th><th>Outcome</th><th class="num">Posts</th><th class="num">Cmts</th><th>Age</th></tr></thead>
              <tbody id="depTbody"></tbody>
            </table><div id="depSent" class="scroll-sentinel">Load more…</div></div>
          </div>
        </div>
      </div>
    `;

    mountInfiniteList({
      targetEl: wrap.querySelector("#arrTbody"),
      sentinelEl: wrap.querySelector("#arrSent"),
      statusEl: wrap.querySelector("#arrStatus"),
      items: arrivals,
      pageSize: 40,
      renderItem: (a) => `<tr>
        <td>${authorHtml(a.author, a.tier, a)}</td>
        <td>${endStateBadge(a.end_state, a.gone_days)}</td>
        <td class="num">${fmtInt(a.posts)}</td>
        <td class="num">${fmtInt(a.comments)}</td>
        <td>${agePill(a.joined)}</td>
      </tr>`,
    });

    mountInfiniteList({
      targetEl: wrap.querySelector("#depTbody"),
      sentinelEl: wrap.querySelector("#depSent"),
      statusEl: wrap.querySelector("#depStatus"),
      items: departures,
      pageSize: 40,
      renderItem: (a) => `<tr>
        <td>${authorHtml(a.author, a.tier, a)}</td>
        <td>${endStateBadge(a.end_state, a.gone_days)}</td>
        <td class="num">${fmtInt(a.posts)}</td>
        <td class="num">${fmtInt(a.comments)}</td>
        <td>${agePill(a.joined)}</td>
      </tr>`,
    });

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
          <h1 class="view-title">Macro Trends</h1>
          <div class="view-sub">Weekly activity, score trajectory, participant counts, and ordinary least-squares trendlines.</div>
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
          <div class="chart-box"><canvas id="vitVolumeChart"></canvas></div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-head">
            <div>
              <div class="card-title">Post &amp; Comment Score Trajectory</div>
              <div class="card-sub">Weekly mean post peak score (with OLS linear regression) alongside mean comment score</div>
            </div>
            <div style="display:flex;gap:6px">
              <button class="btn btn-sm" id="vitGoPosts">Timespan Explorer →</button>
              <button class="btn btn-sm" id="vitGoCmts">Top Comments →</button>
            </div>
          </div>
          <div class="chart-box-sm"><canvas id="vitScoreChart"></canvas></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title">Weekly Vitality Ledger (with Week-over-Week Deltas)</div>
            <div class="card-sub">Green ▲ / Red ▼ arrows show change from the prior week</div>
          </div>
          <div class="table-wrap"><table class="data">
            <thead>
              <tr><th>Week</th><th class="num">Start</th><th class="num">Posts</th><th class="num">Comments</th><th class="num">Active Users</th><th class="num">Avg Post Score</th><th class="num">Avg Sticky Score</th><th class="num">Avg Cmt Score</th><th class="num">Cmts / Post</th></tr>
            </thead>
            <tbody>
              ${activeFull
                .map((w, i) => {
                  const p = i > 0 ? activeFull[i - 1] : null;
                  return `<tr style="${w.week === electionWk.week ? "background:rgba(245,158,11,0.08)" : ""}">
                    <td class="mono">${esc(w.week)} ${w.week === electionWk.week ? '<span class="sig-pill sig-power">election</span>' : ""}</td>
                    <td class="num muted">${w.start_day}</td>
                    <td class="num">${fmtInt(w.posts)}${deltaArrowHtml(w.posts, p?.posts, true)}</td>
                    <td class="num">${fmtInt(w.comments)}${deltaArrowHtml(w.comments, p?.comments, true)}</td>
                    <td class="num">${fmtInt(w.active_authors)}${deltaArrowHtml(w.active_authors, p?.active_authors, true)}</td>
                    <td class="num">${w.avg_post_score}${deltaArrowHtml(w.avg_post_score, p?.avg_post_score, false)}</td>
                    <td class="num">${w.avg_sticky_score}${deltaArrowHtml(w.avg_sticky_score, p?.avg_sticky_score, false)}</td>
                    <td class="num">${w.avg_cmt_score}${deltaArrowHtml(w.avg_cmt_score, p?.avg_cmt_score, false)}</td>
                    <td class="num">${w.avg_cmts_per_post}${deltaArrowHtml(w.avg_cmts_per_post, p?.avg_cmts_per_post, false)}</td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table></div>
        </div>
      `;
      renderVitalityVolumeChart("vitVolumeChart", spanWeeks.length ? spanWeeks : weeks);
      renderScoreDecayChart("vitScoreChart", spanWeeks.length ? spanWeeks : weeks);
      body.querySelector("#vitGoPosts").addEventListener("click", () => nav?.go?.("daily"));
      body.querySelector("#vitGoCmts").addEventListener("click", () => nav?.go?.("comments"));
    } else {
      body.innerHTML = `
        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">Weekly Participant Turnover</div>
              <div class="card-sub">First-time seen vs last-seen users per full week · <b>click any bar</b> to inspect all arrivals &amp; departures below</div>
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

  const urlState = urlBind(state, { selectedTurnoverWeek: "s" });
  return { render, getUrlState: urlState.getUrlState, setUrlState: urlState.setUrlState, getSubtabs, getActiveSubtab, setSubtab };
}
