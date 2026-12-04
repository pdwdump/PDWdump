// Cliques & Mod Ops: Sticky Reply Cliques + 7x24 Shift Heatmap, Weekly HHI & Privilege Share
// (Individual Moderator, Modpet, Shadow & Troll tables live cleanly inside User Directory!)

import { authorHtml, esc, fmtInt, mountInfiniteList } from "../api.js";
import { heatmapHtml, renderWeeklyHHIChart } from "../charts.js";

export function createModsView(ctx, nav) {
  const state = {
    tab: "cliques", // cliques | ops
  };
  let container = null;

  function getSubtabs() {
    return [
      { key: "cliques", label: "Reply Cliques" },
      { key: "ops", label: "Shift Heatmap & HHI" },
    ];
  }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) {
    state.tab = key;
    if (container) render(container);
  }

  function render(el) {
    container = el;
    const r = ctx.manifest.radar;
    const hhiLatest = ctx.manifest.weekly_hhi?.[ctx.manifest.weekly_hhi.length - 1];

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Cliques &amp; Mod Operations</h1>
          <div class="view-sub">Mutual reply networks inside sticky threads, 7×24 UTC sticky placement shifts, and weekly editorial concentration (HHI).</div>
        </div>
        <div style="display:flex;gap:6px">
          <button class="btn btn-sm" id="goModRosterBtn">View 24 Moderators →</button>
          <button class="btn btn-sm" id="goModpetsBtn">View Modpets →</button>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Sticky Reply Cliques</div><div class="kpi-val" style="color:var(--amber)">${r.cliques.length}</div><div class="kpi-note">≥10 mutual sticky replies</div></div>
        <div class="kpi-tile"><div class="kpi-label">Total Real Stickies</div><div class="kpi-val">${fmtInt(ctx.manifest.totals.stickies)}</div><div class="kpi-note">mapped onto 7×24 UTC grid</div></div>
        <div class="kpi-tile"><div class="kpi-label">Latest Weekly HHI</div><div class="kpi-val">${hhiLatest ? hhiLatest.hhi : "—"}</div><div class="kpi-note">top author ${hhiLatest ? hhiLatest.top_share + "%" : "—"}</div></div>
        <div class="kpi-tile"><div class="kpi-label">Total Removals / Nukes</div><div class="kpi-val" style="color:var(--rose)">${fmtInt(ctx.manifest.totals.removals)}</div><div class="kpi-note">${fmtInt(ctx.manifest.totals.nukes)} nuked</div></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="modTabBar">
            <button class="seg-btn ${state.tab === "cliques" ? "active" : ""}" data-t="cliques">Reply Cliques (${r.cliques.length})</button>
            <button class="seg-btn ${state.tab === "ops" ? "active" : ""}" data-t="ops">Shift Heatmap &amp; HHI</button>
          </div>
        </div>
        <div id="modTabBody"></div>
      </div>
    `;

    el.querySelector("#goModRosterBtn").addEventListener("click", () => nav?.openUsersSubtab?.("mods"));
    el.querySelector("#goModpetsBtn").addEventListener("click", () => nav?.openUsersSubtab?.("modpet"));

    const draw = () => {
      const b = el.querySelector("#modTabBody");
      if (state.tab === "cliques") {
        b.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
            <div class="muted" style="font-size:12px">
              Pairs of users repeatedly replying directly to each other inside sticky threads (all-time, minimum 10 mutual sticky replies).
            </div>
            <div id="clqStatus" class="mono muted" style="font-size:11.5px"></div>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>User A</th><th>User B</th><th class="num">Mutual Sticky Replies ↓</th></tr></thead>
            <tbody id="clqTbody"></tbody>
          </table></div>
          <div id="clqSentinel" class="scroll-sentinel">Loading more cliques…</div>
        `;
        mountInfiniteList({
          targetEl: b.querySelector("#clqTbody"),
          sentinelEl: b.querySelector("#clqSentinel"),
          statusEl: b.querySelector("#clqStatus"),
          items: r.cliques || [],
          pageSize: 40,
          renderItem: (c) => `<tr><td>${authorHtml(c.a, c.tier_a)}</td><td>${authorHtml(c.b, c.tier_b)}</td><td class="num"><span class="sig-pill sig-power">${c.replies}</span></td></tr>`,
        });
      } else {
        const privTot = Object.values(r.privilege_share).reduce((a, x) => a + x, 0) || 1;
        const maxRemSrc = Math.max(1, ...Object.values(r.removal_sources));
        b.innerHTML = `
          <div class="grid-2" style="margin-bottom:14px">
            <div>
              <div class="kpi-label" style="margin-bottom:6px">All-Time Sticky Placement Heatmap (7×24 UTC)</div>
              ${heatmapHtml(r.global_heatmap)}
            </div>
            <div>
              <div class="kpi-label" style="margin-bottom:6px">Weekly Sticky-Author Concentration (HHI)</div>
              <div class="chart-box-sm"><canvas id="modHhiChart"></canvas></div>
            </div>
          </div>

          <div class="grid-3">
            <div>
              <div class="kpi-label" style="margin-bottom:6px">Sticky Slot Share by Tier</div>
              ${[
                ["mod", "var(--rose)"],
                ["modpet", "var(--amber)"],
                ["power", "var(--emerald)"],
                ["shadow", "#c084fc"],
                ["shill", "var(--orange)"],
                ["bot", "var(--cyan)"],
                ["regular", "var(--muted)"],
              ]
                .map(([t, col]) => {
                  const v = r.privilege_share[t] || 0;
                  const pct = ((100 * v) / privTot).toFixed(1);
                  return `<div class="meter-row">
                    <div class="meter-label" style="width:90px">${t}</div>
                    <div class="meter-track"><div class="meter-fill" style="width:${pct}%;background:${col}"></div></div>
                    <div class="meter-val">${pct}% (${fmtInt(v)})</div>
                  </div>`;
                })
                .join("")}
            </div>

            <div>
              <div class="kpi-label" style="margin-bottom:6px">Removal Sources</div>
              ${Object.entries(r.removal_sources)
                .map(
                  ([src, cnt]) => `<div class="meter-row">
                    <div class="meter-label" style="width:130px">${esc(src)}</div>
                    <div class="meter-track"><div class="meter-fill" style="width:${(100 * cnt) / maxRemSrc}%;background:var(--rose)"></div></div>
                    <div class="meter-val">${fmtInt(cnt)}</div>
                  </div>`
                )
                .join("")}
            </div>

            <div>
              <div class="kpi-label" style="margin-bottom:6px">Removal Rate by Account Age</div>
              ${r.removal_by_age
                .map(
                  (c) => `<div class="meter-row">
                    <div class="meter-label" style="width:75px">${c.cohort}</div>
                    <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, c.rate * 3.5)}%;background:var(--rose)"></div></div>
                    <div class="meter-val">${c.rate}%</div>
                  </div>`
                )
                .join("")}
            </div>
          </div>
        `;
        renderWeeklyHHIChart("modHhiChart", ctx.manifest.weekly_hhi);
      }
    };

    el.querySelectorAll("#modTabBar .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tab = btn.dataset.t;
        el.querySelectorAll("#modTabBar .seg-btn").forEach((x) => x.classList.toggle("active", x === btn));
        nav?.syncSubtabs?.();
        draw();
      });
    });

    draw();
  }

  return { render, getSubtabs, getActiveSubtab, setSubtab };
}
