// Dedicated Daily Explorer: Clean 2-Column Calendar + Notable Days Header & Full Day Dossier

import {
  authorHtml,
  esc,
  fmtDurMin,
  fmtInt,
  loadDay,
} from "../api.js";
import { renderHourlyChart } from "../charts.js";
import { openPostDrawer } from "../drawer.js";

const METRICS = [
  { key: "anomaly", label: "Anomaly", rgb: "245, 158, 11" },
  { key: "stickies", label: "Stickies", rgb: "245, 158, 11" },
  { key: "removals", label: "Removals", rgb: "251, 113, 133" },
  { key: "vote_spikes", label: "Votes", rgb: "167, 139, 250" },
];

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function createDailyView(ctx, nav) {
  const daysList = ctx.manifest.calendar;
  const dayMap = new Map(daysList.map((d) => [d.day, d]));
  const months = ctx.manifest.months;
  const latestDay = daysList[daysList.length - 1]?.day;

  const state = {
    metric: "anomaly",
    selectedDay: latestDay,
    pickerMonth: latestDay ? latestDay.slice(0, 7) : months[0],
    dayTab: "stickies",
  };

  let container = null;

  function getSubtabs() {
    return [
      { key: "stickies", label: "Stickies" },
      { key: "top_comments", label: "Top Comments" },
      { key: "anomalies", label: "Vote Anomalies" },
      { key: "removals", label: "Removals & Nukes" },
      { key: "authors", label: "Notable Users" },
    ];
  }
  function getActiveSubtab() { return state.dayTab; }
  function setSubtab(key) {
    state.dayTab = key;
    if (container) loadAndRenderDay();
  }

  function selectDay(day) {
    if (!dayMap.has(day)) return;
    state.selectedDay = day;
    state.pickerMonth = day.slice(0, 7);
    if (container) render(container);
  }

  function stepDay(delta) {
    const idx = daysList.findIndex((d) => d.day === state.selectedDay);
    const next = daysList[idx + delta];
    if (next) selectDay(next.day);
  }

  function stepMonth(delta) {
    const idx = months.indexOf(state.pickerMonth);
    const nextYm = months[idx + delta];
    if (!nextYm) return;
    state.pickerMonth = nextYm;
    const first = daysList.find((d) => d.day.startsWith(nextYm));
    if (first) state.selectedDay = first.day;
    if (container) render(container);
  }

  function render(el) {
    container = el;
    const mSpec = METRICS.find((m) => m.key === state.metric) || METRICS[0];
    const maxVal = Math.max(1, ...daysList.map((d) => d[state.metric] || 0));

    const ym = state.pickerMonth;
    const y = Number(ym.slice(0, 4));
    const mIdx = Number(ym.slice(5, 7)) - 1;
    const firstDow = (new Date(Date.UTC(y, mIdx, 1)).getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(y, mIdx + 1, 0)).getUTCDate();
    const mDays = daysList.filter((d) => d.day.startsWith(ym));

    // Top 5 notable days in this month by the active calendar metric
    const hotDays = [...mDays]
      .sort((a, b) => (b[state.metric] || 0) - (a[state.metric] || 0))
      .slice(0, 6);

    let cells = "";
    for (let i = 0; i < firstDow; i++) cells += `<div class="cal-cell empty"></div>`;
    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const ds = `${ym}-${String(dayNum).padStart(2, "0")}`;
      const info = dayMap.get(ds);
      if (!info) {
        cells += `<div class="cal-cell empty" style="opacity:0.2">${dayNum}</div>`;
        continue;
      }
      const val = info[state.metric] || 0;
      const alpha = val === 0 ? 0.05 : Math.min(0.92, 0.14 + 0.78 * Math.sqrt(val / maxVal));
      const isSel = state.selectedDay === ds;
      const tip = `${ds} | anomaly ${info.anomaly} | ${info.stickies} stickies | ${info.removals} rem (${info.nukes} nuke) | ${info.vote_spikes} vote`;
      cells += `<div class="cal-cell ${isSel ? "selected" : ""}" data-day="${ds}" style="background:rgba(${mSpec.rgb}, ${alpha.toFixed(2)})" title="${esc(tip)}">${dayNum}</div>`;
    }

    const selInfo = dayMap.get(state.selectedDay);

    container.innerHTML = `
      <div class="card" style="margin-bottom:14px">
        <div class="daily-top-grid">
          <!-- Left: Crisp Single-Month Calendar -->
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px">
              <button class="btn btn-sm" id="dailyPrevMonth" title="Previous month">‹</button>
              <select id="dailyMonthSel" class="input" style="flex:1;text-align:center;padding:4px 6px">
                ${months
                  .map((m) => {
                    const mi = Number(m.slice(5, 7)) - 1;
                    return `<option value="${m}" ${m === ym ? "selected" : ""}>${MONTH_NAMES[mi]} ${m.slice(0, 4)}</option>`;
                  })
                  .join("")}
              </select>
              <button class="btn btn-sm" id="dailyNextMonth" title="Next month">›</button>
            </div>
            <div class="cal-dow-row">${["M", "T", "W", "T", "F", "S", "S"].map((x) => `<div class="cal-dow">${x}</div>`).join("")}</div>
            <div class="cal-days-grid">${cells}</div>
          </div>

          <!-- Right: Selected Day Controls & Notable Days Quick-Jump -->
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <button class="btn btn-sm" id="dailyPrevBtn" title="Previous day">← Prev</button>
                <span style="font-size:18px;font-weight:700;font-family:var(--mono)">${esc(state.selectedDay)}</span>
                <button class="btn btn-sm" id="dailyNextBtn" title="Next day">Next →</button>
                ${selInfo ? `<span class="sig-pill ${selInfo.anomaly >= 60 ? "sig-mod" : selInfo.anomaly >= 35 ? "sig-power" : "sig-ok"}">Anomaly ${selInfo.anomaly}/100</span>` : ""}
              </div>
              <div class="seg-bar" id="dailyMetricBar">
                ${METRICS.map((m) => `<button class="seg-btn ${m.key === state.metric ? "active" : ""}" data-metric="${m.key}">${m.label}</button>`).join("")}
              </div>
            </div>

            ${
              selInfo
                ? `<div class="grid-5" style="margin-bottom:12px">
                    <div class="kpi-tile"><div class="kpi-label">Posts</div><div class="kpi-val">${fmtInt(selInfo.posts)}</div></div>
                    <div class="kpi-tile"><div class="kpi-label">Comments</div><div class="kpi-val">${fmtInt(selInfo.comments)}</div></div>
                    <div class="kpi-tile"><div class="kpi-label">Stickies</div><div class="kpi-val" style="color:var(--amber)">${fmtInt(selInfo.stickies)}</div></div>
                    <div class="kpi-tile"><div class="kpi-label">Removals</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(selInfo.removals)}</div><div class="kpi-note">${selInfo.nukes} nuked</div></div>
                    <div class="kpi-tile"><div class="kpi-label">Vote Spikes</div><div class="kpi-val" style="color:var(--violet)">${fmtInt(selInfo.vote_spikes)}</div></div>
                  </div>`
                : ""
            }

            <div class="kpi-label">Top ${mSpec.label} Days in ${MONTH_NAMES[mIdx]} ${y}</div>
            <div class="hot-day-list">
              ${hotDays
                .map(
                  (hd) => `<button class="hot-day-chip ${hd.day === state.selectedDay ? "active" : ""}" data-jump-day="${hd.day}">${hd.day.slice(5)} · ${mSpec.label.toLowerCase()} ${fmtInt(hd[state.metric])}</button>`
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>

      <div id="dailyDossierWrap"></div>
    `;

    container.querySelector("#dailyPrevMonth").addEventListener("click", () => stepMonth(-1));
    container.querySelector("#dailyNextMonth").addEventListener("click", () => stepMonth(1));
    container.querySelector("#dailyPrevBtn").addEventListener("click", () => stepDay(-1));
    container.querySelector("#dailyNextBtn").addEventListener("click", () => stepDay(1));
    container.querySelector("#dailyMonthSel").addEventListener("change", (e) => {
      state.pickerMonth = e.target.value;
      const firstOfMonth = daysList.find((d) => d.day.startsWith(state.pickerMonth));
      if (firstOfMonth) state.selectedDay = firstOfMonth.day;
      render(container);
    });
    container.querySelectorAll("#dailyMetricBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.metric = b.dataset.metric;
        render(container);
      });
    });
    container.querySelectorAll(".cal-cell[data-day], .hot-day-chip[data-jump-day]").forEach((c) => {
      c.addEventListener("click", () => selectDay(c.dataset.day || c.dataset.jumpDay));
    });

    loadAndRenderDay();
  }

  async function loadAndRenderDay() {
    const wrap = container.querySelector("#dailyDossierWrap");
    wrap.innerHTML = `<div class="card mono muted" style="text-align:center;padding:28px">Loading ${state.selectedDay}…</div>`;
    const d = await loadDay(state.selectedDay);
    const s = d.summary;

    const bannedToday = d.banned_users || [];
    const tabs = [
      { key: "stickies", label: `Stickies (${d.stickies.length})` },
      { key: "top_comments", label: `Top Comments (${(d.top_comments || []).length})` },
      { key: "anomalies", label: `Vote Anomalies (${d.flagged_posts.length + d.vote_spikes.length})` },
      { key: "removals", label: `Removals & Bans (${d.removals.length} · ${bannedToday.length} users)` },
      { key: "authors", label: `Notable Users (${d.flagged_authors.length})` },
    ];

    wrap.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div class="card-title">24-Hour UTC Activity, Stickies &amp; Comment Removals (${esc(d.day)})</div>
          <div class="mono muted" style="font-size:11.5px">hi-reg: ${s.hi_reg} pts · sticky avg: ${s.sticky_avg} pts · ${fmtInt(s.removals)} cmts rem · <span style="color:var(--rose)">${bannedToday.length} users banned/muzzled</span></div>
        </div>

        <div class="chart-box-sm" style="margin-bottom:14px"><canvas id="dayHourlyChart"></canvas></div>

        <div style="margin-bottom:12px">
          <div class="seg-bar" id="dayTabBar">
            ${tabs.map((t) => `<button class="seg-btn ${t.key === state.dayTab ? "active" : ""}" data-tab="${t.key}">${t.label}</button>`).join("")}
          </div>
        </div>

        <div id="dayTabBody"></div>
      </div>
    `;

    renderHourlyChart("dayHourlyChart", d.hourly);

    const renderTab = () => {
      const tb = wrap.querySelector("#dayTabBody");
      if (state.dayTab === "stickies") {
        tb.innerHTML = d.stickies.length
          ? `<div class="table-wrap"><table class="data">
              <thead><tr><th>Title</th><th>Author</th><th class="num">TTL</th><th class="num">Dur</th><th class="num">Score</th><th class="num">Cmts</th><th class="num">Lift</th></tr></thead>
              <tbody>
                ${d.stickies
                  .map(
                    (p, idx) => `<tr class="clickable" data-sticky-idx="${idx}">
                      <td><span class="post-link">${esc(p.title)}</span><div class="mono muted" style="font-size:10.5px">${esc(p.domain || "self")}${p.x_handle ? ` · @${esc(p.x_handle)}` : ""}</div></td>
                      <td>${authorHtml(p.author, p.tier)}</td>
                      <td class="num">${fmtDurMin(p.ttl_min)}</td>
                      <td class="num">${fmtDurMin(p.dur_min)}</td>
                      <td class="num">${fmtInt(p.peak_score)}</td>
                      <td class="num">${fmtInt(p.peak_comments)}</td>
                      <td class="num">${p.lift != null ? `<span class="sig-pill ${p.lift >= 2 ? "sig-power" : ""}">${p.lift}x</span>` : "—"}</td>
                    </tr>`
                  )
                  .join("")}
              </tbody>
            </table></div>`
          : `<div class="muted">No real-flagged stickies on ${d.day}.</div>`;

        tb.querySelectorAll("tr[data-sticky-idx]").forEach((tr) => {
          tr.addEventListener("click", (e) => {
            if (e.target.closest(".author-link")) return;
            const item = d.stickies[Number(tr.dataset.stickyIdx)];
            openPostDrawer({ ...item, month: d.month, is_stickied: true });
          });
        });
      } else if (state.dayTab === "top_comments") {
        const tcList = d.top_comments || [];
        tb.innerHTML = tcList.length
          ? tcList
              .map(
                (c) => `<div class="evidence-item">
                  <div class="evidence-meta">
                    <span class="sig-pill sig-ok">+${fmtInt(c.score)} pts</span>
                    ${authorHtml(c.author, c.tier)}
                    ${c.is_sticky_post ? '<span class="sig-pill sig-power">sticky thread</span>' : ""}
                    <span class="post-link muted" data-post-id="${c.post_id}" data-post-uuid="${esc(c.post_uuid || "")}" data-post-month="${d.month}">on: ${esc(c.post_title || "#" + c.post_id)}</span>
                  </div>
                  <div class="evidence-text">${esc(c.text)}</div>
                </div>`
              )
              .join("")
          : `<div class="muted">No top comments captured on ${d.day}.</div>`;
      } else if (state.dayTab === "anomalies") {
        tb.innerHTML = `
          <div class="kpi-label" style="margin-bottom:6px">Flagged Posts (${d.flagged_posts.length}) — silent boosts, flat-discussion jumps, instant/failed stickies</div>
          ${
            d.flagged_posts.length
              ? `<div class="table-wrap" style="margin-bottom:14px"><table class="data">
                  <thead><tr><th>Post</th><th>Author</th><th>Flags</th><th class="num">Score</th><th class="num">Cmts</th><th class="num">Flat Jump</th></tr></thead>
                  <tbody>${d.flagged_posts
                    .map(
                      (p) => `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${d.month}">
                        <td><span class="post-link">${esc(p.title)}</span></td>
                        <td>${authorHtml(p.author, p.tier)}</td>
                        <td>${p.flags.map((f) => `<span class="sig-pill ${f.includes("sticky") ? "sig-power" : "sig-vote"}" style="margin-right:3px">${esc(f)}</span>`).join("")}</td>
                        <td class="num">${fmtInt(p.peak_score)}</td>
                        <td class="num">${fmtInt(p.peak_comments)}</td>
                        <td class="num">${p.flat_jump_score ? `+${p.flat_jump_score} (+${p.flat_jump_cmts}c / ${p.flat_jump_dt_min}m)` : "—"}</td>
                      </tr>`
                    )
                    .join("")}</tbody>
                </table></div>`
              : `<div class="muted" style="margin-bottom:12px">No flagged posts on ${d.day}.</div>`
          }
          <div class="kpi-label" style="margin-bottom:6px">Fast Comment Vote-Bombs ≤75m (${d.vote_spikes.length})</div>
          ${
            d.vote_spikes.length
              ? d.vote_spikes
                  .map(
                    (sp) => `<div class="evidence-item">
                      <div class="evidence-meta">
                        ${authorHtml(sp.author, sp.tier)}
                        <span class="sig-pill sig-vote">+${sp.delta_score} pts in ${sp.dt_min}m (${sp.vel_hr}/hr)</span>
                        <span class="post-link muted" data-post-id="${sp.post_id}" data-post-uuid="${esc(sp.post_uuid || "")}" data-post-month="${d.month}">on: ${esc(sp.post_title)}</span>
                      </div>
                      ${sp.snippet ? `<div class="evidence-text">${esc(sp.snippet)}</div>` : ""}
                    </div>`
                  )
                  .join("")
              : `<div class="muted">No fast (≤75m) comment vote-bombs detected on ${d.day}.</div>`
          }
        `;
      } else if (state.dayTab === "removals") {
        const usersHtml = bannedToday.length
          ? `<div class="kpi-label" style="margin-bottom:6px;color:var(--rose)">Users Banned / Auto-Muzzled on ${esc(d.day)} (${bannedToday.length})</div>
             <div class="table-wrap" style="margin-bottom:14px"><table class="data">
               <thead><tr><th>User</th><th>Outcome</th><th class="num">Posts</th><th class="num">Comments</th><th class="num">Removed</th><th class="num">Nuked</th><th>Age</th></tr></thead>
               <tbody>
                 ${bannedToday
                   .map(
                     (u) => `<tr>
                       <td>${authorHtml(u.author, u.tier)}</td>
                       <td><span class="pill state-${esc(u.end_state)}">${esc(u.end_state)}</span></td>
                       <td class="num">${fmtInt(u.posts)}</td>
                       <td class="num">${fmtInt(u.comments)}</td>
                       <td class="num" style="color:var(--rose)">${fmtInt(u.removed)}</td>
                       <td class="num">${fmtInt(u.nuked)}</td>
                       <td class="mono muted">${esc(u.joined || "—")}</td>
                     </tr>`
                   )
                   .join("")}
               </tbody>
             </table></div>`
          : "";
        const cmtsHtml = d.removals.length
          ? `<div class="kpi-label" style="margin-bottom:6px">Notable Comment Removals &amp; Nukes (${d.removals.length})</div>` +
            d.removals
              .map(
                (r) => `<div class="evidence-item">
                  <div class="evidence-meta">
                    ${authorHtml(r.author, r.tier)}
                    <span class="sig-pill sig-mod">${esc(r.source)}</span>
                    ${r.is_sticky_post ? '<span class="sig-pill sig-power">sticky thread</span>' : ""}
                    <span class="mono muted">score ${r.score}</span>
                    <span class="post-link muted" data-post-id="${r.post_id}" data-post-uuid="${esc(r.post_uuid || "")}" data-post-month="${d.month}">on: ${esc(r.post_title)}</span>
                  </div>
                  ${r.snippet ? `<div class="evidence-text">${esc(r.snippet)}</div>` : `<div class="mono muted" style="font-size:11px">[comment body scrubbed by site upon removal]</div>`}
                </div>`
              )
              .join("")
          : `<div class="muted">No moderator/nuke removals recorded on ${d.day}.</div>`;
        tb.innerHTML = usersHtml + cmtsHtml;
      } else {
        tb.innerHTML = d.flagged_authors.length
          ? `<div class="table-wrap"><table class="data">
              <thead><tr><th>Author</th><th class="num">Day Cmts</th><th class="num">Bot</th><th class="num">Rem</th><th class="num">Vote</th><th class="num">Rem %</th></tr></thead>
              <tbody>${d.flagged_authors
                .map(
                  (a) => `<tr>
                    <td>${authorHtml(a.author, a.tier)}</td>
                    <td class="num">${fmtInt(a.day_cmts)}</td>
                    <td class="num">${a.bot_score >= 30 ? `<span class="sig-pill sig-bot">${a.bot_score}</span>` : a.bot_score}</td>
                    <td class="num">${(a.rem_score || 0) >= 40 ? `<span class="sig-pill sig-mod">${a.rem_score}</span>` : a.rem_score || 0}</td>
                    <td class="num">${a.vote_score >= 25 ? `<span class="sig-pill sig-vote">${a.vote_score}</span>` : a.vote_score}</td>
                    <td class="num">${a.rem_rate}%</td>
                  </tr>`
                )
                .join("")}</tbody>
            </table></div>`
          : `<div class="muted">No notable flagged authors active on ${d.day}.</div>`;
      }
    };

    wrap.querySelectorAll("#dayTabBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.dayTab = b.dataset.tab;
        wrap.querySelectorAll("#dayTabBar .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        nav?.syncSubtabs?.();
        renderTab();
      });
    });

    renderTab();
  }

  return { render, selectDay, getSubtabs, getActiveSubtab, setSubtab };
}
