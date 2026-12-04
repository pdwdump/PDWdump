// Bots, Copy-Paste Spammers, Shills & Sticky Snipers (Selective & Sorted by Highest Signal First)

import { authorHtml, clockStripHtml, endStateBadge, esc, fmtInt, mountInfiniteList, tzPill } from "../api.js";

export function createBotsView(ctx, nav) {
  const state = {
    mode: "bots", // bots | repeaters | snipers | shills
  };
  let container = null;
  function getSubtabs() {
    return [
      { key: "bots", label: "Bot Signals" },
      { key: "repeaters", label: "Copy-Paste Spammers" },
      { key: "snipers", label: "Sticky & /new Snipers" },
      { key: "shills", label: "Domain, @X & Topic Shills" },
    ];
  }
  function getActiveSubtab() { return state.mode; }
  function setSubtab(key) { state.mode = key; if (container) render(container); }

  function render(el) {
    container = el;
    const pool = ctx.roleAuthors.bots_shills || [];
    const inRange = (a) => ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to);
    // Balanced selective thresholds, strictly sorted highest signal first
    const bots = pool
      .filter((a) => a.bot_score >= 35 && inRange(a))
      .sort((a, b) => b.bot_score - a.bot_score || b.entropy - a.entropy || b.posts + b.comments - (a.posts + a.comments));

    const repeaters = pool
      .filter((a) => a.dup_pct >= 14 && inRange(a))
      .sort((a, b) => b.dup_pct - a.dup_pct || b.comments - a.comments);

    const snipers = pool
      .filter((a) => (a.sticky_snipes >= 6 || (a.fast_cmts >= 15 && a.fast_rate >= 2.5)) && inRange(a))
      .sort((a, b) => b.sticky_snipes - a.sticky_snipes || b.fast_cmts - a.fast_cmts);

    const shills = pool
      .filter((a) => a.shill_score >= 25 && inRange(a))
      .sort((a, b) => b.shill_score - a.shill_score || b.posts - a.posts);

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Bots, Copy-Paste Repeaters, Snipers &amp; Shills</h1>
          <div class="view-sub">Selective mechanical behavior detectors — ranked strictly from strongest signal down. Click any user to inspect their 24h clock &amp; repeated text.</div>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile">
          <div class="kpi-label">High-Conviction Bots</div>
          <div class="kpi-val" style="color:var(--cyan)">${bots.length}</div>
          <div class="kpi-note">0–1h sleep gap / automated feeders</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Copy-Paste Repeaters</div>
          <div class="kpi-val">${repeaters.length}</div>
          <div class="kpi-note">≥14% duplicate comment bodies</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Sticky / /new Snipers</div>
          <div class="kpi-val" style="color:var(--amber)">${snipers.length}</div>
          <div class="kpi-note">sub-60s / sub-120s comment campers</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Domain, @X &amp; Topic Shills</div>
          <div class="kpi-val" style="color:var(--orange)">${shills.length}</div>
          <div class="kpi-note">pushing 1 domain, @X handle, or topic</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="botModeBar">
            <button class="seg-btn ${state.mode === "bots" ? "active" : ""}" data-m="bots">Bot Signals (${bots.length})</button>
            <button class="seg-btn ${state.mode === "repeaters" ? "active" : ""}" data-m="repeaters">Copy-Paste Spammers (${repeaters.length})</button>
            <button class="seg-btn ${state.mode === "snipers" ? "active" : ""}" data-m="snipers">Sticky &amp; /new Snipers (${snipers.length})</button>
            <button class="seg-btn ${state.mode === "shills" ? "active" : ""}" data-m="shills">Domain, @X &amp; Topic Shills (${shills.length})</button>
          </div>
          <div id="botStatus" class="mono muted" style="font-size:11.5px"></div>
        </div>
        <div id="botBody"></div>
      </div>
    `;

    const draw = () => {
      const b = el.querySelector("#botBody");
      const statusEl = el.querySelector("#botStatus");
      if (state.mode === "bots") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>User</th>
              <th class="num">Bot Score ↓</th>
              <th>Status</th>
              <th>24h UTC Clock</th>
              <th>Est. TZ</th>
              <th class="num">Entropy</th>
              <th class="num">Sleep Gap</th>
              <th class="num">Posts</th>
              <th class="num">Cmts</th>
              <th class="num">Repeat %</th>
              <th>Mechanical Signature</th>
            </tr>
          </thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: bots,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td class="num"><span class="sig-pill sig-bot">${a.bot_score}</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td class="num">${a.entropy}</td>
            <td class="num">${a.sleep_gap}h</td>
            <td class="num">${fmtInt(a.posts)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.dup_pct ? a.dup_pct + "%" : "—"}</td>
            <td class="muted" style="font-size:11.5px">${esc((a.bot_reasons || []).join(" · "))}</td>
          </tr>`,
        });
      } else if (state.mode === "repeaters") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>User</th>
              <th class="num">Duplicate % ↓</th>
              <th>Status</th>
              <th class="num">Comments</th>
              <th class="num">Cmts/Day</th>
              <th class="num">Rem %</th>
              <th>24h Clock</th>
              <th>Est. TZ</th>
              <th>Note (click user to view exact repeated text)</th>
            </tr>
          </thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: repeaters,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td class="num"><span class="sig-pill sig-bot">${a.dup_pct}%</span></td>
            <td>${endStateBadge(a.end_state, a.gone_days)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${a.cmts_per_day}</td>
            <td class="num">${a.rem_rate}%</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
            <td class="muted" style="font-size:11.5px">${esc((a.bot_reasons || []).join(" · ") || "High comment prefix repetition")}</td>
          </tr>`,
        });
      } else if (state.mode === "snipers") {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>User</th>
              <th class="num">Sticky Snipes (&lt;120s) ↓</th>
              <th class="num">Sub-60s Cmts</th>
              <th class="num">Sub-60s %</th>
              <th class="num">Avg Cmt Score</th>
              <th class="num">Total Cmts</th>
              <th>24h Clock</th>
              <th>Est. TZ</th>
            </tr>
          </thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: snipers,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td class="num"><span class="sig-pill sig-power">${fmtInt(a.sticky_snipes)}</span></td>
            <td class="num">${fmtInt(a.fast_cmts)}</td>
            <td class="num">${a.fast_rate}%</td>
            <td class="num">${a.avg_cmt_score}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td>${clockStripHtml(a.hours_24)}</td>
            <td>${tzPill(a.tz)}</td>
          </tr>`,
        });
      } else {
        b.innerHTML = `<div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>User</th>
              <th class="num">Shill Score ↓</th>
              <th>Primary Target</th>
              <th class="num">Posts</th>
              <th class="num">Comments</th>
              <th class="num">Stickies</th>
              <th>Evidence</th>
            </tr>
          </thead>
          <tbody id="botTbody"></tbody>
        </table></div><div id="botSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: b.querySelector("#botTbody"),
          sentinelEl: b.querySelector("#botSentinel"),
          statusEl,
          items: shills,
          pageSize: 40,
          renderItem: (a) => `<tr>
            <td>${authorHtml(a.author, a.tier, a)}</td>
            <td class="num"><span class="sig-pill sig-shill">${a.shill_score}</span></td>
            <td class="mono">${esc(a.shill_target)}</td>
            <td class="num">${fmtInt(a.posts)}</td>
            <td class="num">${fmtInt(a.comments)}</td>
            <td class="num">${fmtInt(a.stickies)}</td>
            <td class="muted" style="font-size:11.5px">${esc((a.shill_reasons || []).join(" · "))}</td>
          </tr>`,
        });
      }
    };

    el.querySelectorAll("#botModeBar .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.m;
        el.querySelectorAll("#botModeBar .seg-btn").forEach((x) => x.classList.toggle("active", x === btn));
        nav?.syncSubtabs?.();
        draw();
      });
    });

    draw();
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
