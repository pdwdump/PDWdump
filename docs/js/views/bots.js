// Bots, Copy-Paste Spammers, /new Snipers & Shills — with status filters, activity sparklines & sortable columns

import { clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, privPill, tzPill, weekStripHtml, xHandleHtml } from "../api.js";
import { urlBind } from "./_ui.js";

function consCell(a) {
  if (!a.clock_cons) return "—";
  return a.clock_cons >= 70 ? `<b style="color:var(--cyan)">${a.clock_cons}%</b>` : `${a.clock_cons}%`;
}
function burstCell(a) {
  if (!a.clock_cons) return "—";
  const v = a.burst.toFixed(2);
  return a.burst <= 0.05 ? `<b style="color:var(--cyan)">${a.burst > 0 ? "+" : ""}${v}</b>` : `${a.burst > 0 ? "+" : ""}${v}`;
}

// Clean badge renderer for Bots & Shills: omits implied 'bot' pill and caps at 2 additional badges max
function botsAuthorHtml(a) {
  const pills = [];
  if (a.tier && a.tier !== "regular" && a.tier !== "bot") pills.push(a.tier);
  for (const t of a.tags || []) {
    if (t && t !== "bot" && !pills.includes(t) && pills.length < 2) pills.push(t);
  }
  const pillHtml = pills.slice(0, 2).map((t) => ` ${privPill(t)}`).join("");
  return `<span class="author-link" data-author="${esc(a.author)}">${esc(a.author)}</span>${pillHtml}`;
}

const TABS = [
  { key: "shills", label: "Domain & @X Shills", sort: "shill_score" },
  { key: "topics", label: "Topic Shills", sort: "shill_score" },
  { key: "bots", label: "Bot Signals", sort: "bot_score" },
  { key: "clockwork", label: "Clockwork & Batch Posters", sort: "clock_rank" },
  { key: "repeaters", label: "Copy-Paste Spammers", sort: "dup_pct" },
  { key: "snipers", label: "/new Snipers (<60s)", sort: "fast_cmts" },
];

// Ranking for the clockwork tab: scheduler fingerprint + batch submission
function clockRank(a) {
  return (a.sched_match >= 50 ? a.sched_match : 0) + Math.max(0, a.clock_cons - 55) * 2 + Math.max(0, -a.burst) * 60 + Math.min(60, a.batch_1s) + Math.min(40, a.batch_posts / 5);
}
// Hard signals (scheduler / batch submission) plus the most consistent clocks for inspection
const isClockwork = (a) =>
  (a.sched_match >= 50 && a.clock_cons >= 70) ||
  (a.clock_cons >= 65 && a.active_days >= 21) ||
  a.batch_1s >= 20 ||
  (a.batch_posts >= 50 && a.batch_posts >= 0.08 * a.posts);

const isTopic = (a) => (a.shill_target || "").startsWith("Topic:");

export function createBotsView(ctx, nav) {
  const state = {
    mode: "shills", // shills | topics | bots | clockwork | repeaters | snipers
    status: "all", // all | active | banned | inactive
    sortKey: "shill_score",
    sortDir: -1,
  };
  let container = null;
  function getSubtabs() {
    return TABS.map(({ key, label }) => ({ key, label }));
  }
  function getActiveSubtab() { return state.mode; }
  function setSubtab(key) {
    state.mode = key;
    state.sortKey = (TABS.find((t) => t.key === key) || TABS[0]).sort;
    state.sortDir = -1;
    if (container) render(container);
  }

  function render(el) {
    container = el;
    const pool = ctx.authorTable || [];
    const reasons = ctx.reasonsMap || {};
    const inRange = (a) => ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to);

    const rawSets = {
      bots: pool.filter((a) => a.bot_score >= 35 && inRange(a)),
      clockwork: pool.filter((a) => isClockwork(a) && inRange(a)).map((a) => Object.assign(a, { clock_rank: clockRank(a) })),
      repeaters: pool.filter((a) => a.dup_pct >= 14 && inRange(a)),
      snipers: pool.filter((a) => a.fast_cmts >= 15 && a.fast_rate >= 2.5 && inRange(a)),
      shills: pool.filter((a) => a.shill_score >= 25 && !isTopic(a) && inRange(a)),
      topics: pool.filter((a) => a.shill_score >= 25 && isTopic(a) && inRange(a)),
    };

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Bots, Copy-Paste Repeaters, /new Snipers &amp; Shills</h1>
          <div class="view-sub">Click any column header to sort. Click any user to inspect their 24h clock, activity history &amp; repeated text.</div>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Shills</div><div class="kpi-val" style="color:var(--orange)">${rawSets.shills.length} / ${rawSets.topics.length}</div><div class="kpi-note">pushing 1 domain or @X handle / 1 topic</div></div>
        <div class="kpi-tile"><div class="kpi-label">Bot Signals</div><div class="kpi-val" style="color:var(--cyan)">${rawSets.bots.length}</div><div class="kpi-note">schedule, batch posting, boilerplate, or sniping</div></div>
        <div class="kpi-tile"><div class="kpi-label">Clockwork &amp; Batch</div><div class="kpi-val" style="color:var(--cyan)">${rawSets.clockwork.length}</div><div class="kpi-note">most consistent clocks, schedulers &amp; seconds-apart posting</div></div>
        <div class="kpi-tile"><div class="kpi-label">Repeaters / Snipers</div><div class="kpi-val">${rawSets.repeaters.length} / <span style="color:var(--amber)">${rawSets.snipers.length}</span></div><div class="kpi-note">≥14% duplicate text / 15+ sub-60s comments</div></div>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
          <div class="seg-bar" id="botModeBar">
            ${TABS.map((t) => `<button class="seg-btn ${state.mode === t.key ? "active" : ""}" data-m="${t.key}">${esc(t.label)} (${rawSets[t.key].length})</button>`).join("")}
          </div>
          <div class="seg-bar" id="botStatusBar"></div>
        </div>
        <div id="botStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div id="botBody"></div>
      </div>
    `;

    const draw = () => {
      const b = el.querySelector("#botBody");
      const statusEl = el.querySelector("#botStatus");
      const base = rawSets[state.mode] || [];
      const counts = {
        all: base.length,
        active: base.filter((a) => a.end_state === "active").length,
        banned: base.filter((a) => a.end_state === "banned").length,
        inactive: base.filter((a) => a.end_state === "silent" || a.end_state === "muzzled").length,
      };
      const stBar = el.querySelector("#botStatusBar");
      stBar.innerHTML = [
        ["all", `All (${fmtInt(counts.all)})`],
        ["active", `Active (${fmtInt(counts.active)})`],
        ["banned", `Banned (${fmtInt(counts.banned)})`],
        ["inactive", `Inactive (${fmtInt(counts.inactive)})`],
      ]
        .map(([k, lbl]) => `<button class="seg-btn ${k === state.status ? "active" : ""}" data-st="${k}">${lbl}</button>`)
        .join("");
      stBar.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.status = btn.dataset.st;
          draw();
        });
      });

      const list = base
        .filter((a) => {
          if (state.status === "all") return true;
          if (state.status === "active") return a.end_state === "active";
          if (state.status === "banned") return a.end_state === "banned";
          return a.end_state === "silent" || a.end_state === "muzzled";
        })
        .sort((a, c) => state.sortDir * ((a[state.sortKey] || 0) - (c[state.sortKey] || 0)));

      const th = (k, lbl) => {
        const act = state.sortKey === k;
        const arr = act ? (state.sortDir === -1 ? " ↓" : " ↑") : "";
        return `<th class="num sortable ${act ? "sorted" : ""}" data-bsort="${k}">${lbl}${arr}</th>`;
      };

      if (state.mode === "bots") {
        b.innerHTML = `<div class="table-wrap sticky-head"><table class="data">
          <thead><tr><th>User</th>${th("bot_score", "Bot Score")}<th>Status</th><th>Activity</th><th>24h Clock</th><th>Est. TZ</th>${th("clock_cons", "Clock Consist.")}${th("burst", "Bursty")}${th("posts", "Posts")}${th("comments", "Cmts")}${th("dup_pct", "Rep %")}<th>Mechanical Signature</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-bot">${a.bot_score}</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td class="num">${consCell(a)}</td>
            <td class="num">${burstCell(a)}</td>
            <td class="num">${fmtInt(a.posts)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.dup_pct ? a.dup_pct + "%" : "—"}</td>
            <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[0] || "")}</td>
          </tr>`,
        });
      } else if (state.mode === "clockwork") {
        b.innerHTML = `
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:9px 12px;margin-bottom:10px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">Reading the clock.</b> All from exact timestamps.
            <b>Clock consistency</b>: how closely each day's 24h activity matches the account's other days (100% = identical hours every day).
            <b>Schedule match</b>: how often the <i>count</i> per hour repeats exactly, which is what a scheduler does.
            <b>Burstiness</b>: people act in bursts (score well above 0); scripts tick evenly (0 or below).
            <b>Batch posts</b>: different links submitted &lt;15s after the previous one; &lt;1s is faster than a person can submit.
            This list also includes the ~3% most consistent clocks (≥65%) for inspection: a consistent clock alone is often just a disciplined human, so look for several signals together (the Bot column only counts strong combinations).
          </div>
          <div class="table-wrap sticky-head"><table class="data">
          <thead><tr><th>User</th>${th("clock_rank", "Rank")}<th>Status</th><th>24h Clock</th>${th("clock_cons", "Clock Consist.")}${th("sched_match", "Schedule Match")}${th("burst", "Bursty")}${th("batch_posts", "Batch <15s")}${th("batch_1s", "<1s")}${th("posts", "Posts")}${th("comments", "Cmts")}${th("bot_score", "Bot")}<th>Signature</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-bot">${Math.round(a.clock_rank)}</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td class="num">${consCell(a)}</td>
            <td class="num">${a.sched_match >= 50 ? `<b style="color:var(--cyan)">${a.sched_match}%</b>` : a.sched_match ? a.sched_match + "%" : "—"}</td>
            <td class="num">${burstCell(a)}</td>
            <td class="num">${a.batch_posts ? fmtInt(a.batch_posts) : "—"}</td>
            <td class="num">${a.batch_1s ? `<b style="color:var(--rose)">${fmtInt(a.batch_1s)}</b>` : "—"}</td>
            <td class="num">${fmtInt(a.posts)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.bot_score}</td>
            <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[0] || "")}</td>
          </tr>`,
        });
      } else if (state.mode === "repeaters") {
        b.innerHTML = `<div class="table-wrap sticky-head"><table class="data">
          <thead><tr><th>User</th>${th("dup_pct", "Dup %")}<th>Status</th>${th("comments", "Cmts")}${th("cmts_per_day", "Cmts/Day")}${th("rem_rate", "Rem %")}<th>Activity</th><th>24h Clock</th><th>Est. TZ</th><th>Go-to copy-paste</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-bot">${a.dup_pct}%</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.cmts_per_day}</td>
            <td class="num">${a.rem_rate}%</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td style="font-size:11.5px;max-width:420px">${
              reasons[a.author]?.[3]
                ? `<span class="copypasta">${esc(reasons[a.author][3])}</span>`
                : `<span class="muted">${esc(reasons[a.author]?.[0] || "near-duplicate comments")}</span>`
            }</td>
          </tr>`,
        });
      } else if (state.mode === "snipers") {
        b.innerHTML = `
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:9px 12px;margin-bottom:10px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">What is /new sniping?</b> Accounts that repeatedly comment within <b>60 seconds</b> of a post going live, measured from exact post and comment timestamps. It suggests camping <code>/new</code> or a polling script; early comments do collect more upvotes (see Threads &amp; Scores → Early-Comment Advantage).
          </div>
          <div class="table-wrap sticky-head"><table class="data">
          <thead><tr><th>User</th>${th("fast_cmts", "Sub-60s")}${th("fast_rate", "Sub-60s %")}${th("avg_cmt_score", "Avg Score")}${th("comments", "Total Cmts")}<th>Activity</th><th>24h Clock</th><th>Est. TZ</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-power">${fmtInt(a.fast_cmts)}</span></td>
            <td class="num">${a.fast_rate}%</td>
            <td class="num">${a.avg_cmt_score}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
          </tr>`,
        });
      } else {
        b.innerHTML = `<div class="table-wrap sticky-head"><table class="data">
          <thead><tr><th>User</th>${th("shill_score", "Shill Score")}<th>Status</th><th>${state.mode === "topics" ? "Topic" : "Primary Target"}</th><th>Activity</th><th>24h Clock</th><th>Est. TZ</th>${th("posts", "Posts")}${th("comments", "Cmts")}${th("stickies", "Stickies")}<th>Evidence</th></tr></thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: list,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${botsAuthorHtml(a)}</td>
            <td class="num"><span class="sig-pill sig-shill">${a.shill_score}</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="mono">${a.shill_target?.startsWith("@") ? xHandleHtml(a.shill_target) : esc((a.shill_target || "").replace(/^Topic:\s*/, ""))}</td>
            <td>${weekStripHtml(a.weekly, ctx.manifest.weeks)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td class="num">${fmtInt(a.posts)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${fmtInt(a.stickies)}</td>
            <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[1] || "")}</td>
          </tr>`,
        });
      }

      b.querySelectorAll("th[data-bsort]").forEach((hdr) => {
        hdr.addEventListener("click", () => {
          const k = hdr.dataset.bsort;
          if (state.sortKey === k) state.sortDir *= -1;
          else {
            state.sortKey = k;
            state.sortDir = -1;
          }
          draw();
        });
      });
    };

    el.querySelectorAll("#botModeBar .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSubtab(btn.dataset.m);
        nav?.syncSubtabs?.();
      });
    });

    draw();
  }

  const urlState = urlBind(state, { status: "s", sortKey: "s", sortDir: "n" });
  return { render, getUrlState: urlState.getUrlState, setUrlState: urlState.setUrlState, getSubtabs, getActiveSubtab, setSubtab };
}
