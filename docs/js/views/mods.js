// Cliques & Mod Ops: Rich Data-Backed Reply Cliques + Shift Heatmap, HHI Interpretation & Top Sticky Monopolists

import { authorHtml, esc, fmtInt, mountInfiniteList, tzPill } from "../api.js";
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
    const ss = r.shift_summary || {};
    const hhiLatest = ctx.manifest.weekly_hhi?.[ctx.manifest.weekly_hhi.length - 1];

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Cliques &amp; Mod Operations</h1>
          <div class="view-sub">Mutual reply networks inside stickied threads, 7×24 UTC sticky placement shifts, and editorial concentration (HHI).</div>
        </div>
        <div style="display:flex;gap:6px">
          <button class="btn btn-sm" id="goModRosterBtn">View 24 Moderators →</button>
          <button class="btn btn-sm" id="goModpetsBtn">View Modpets →</button>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Sticky Reply Cliques</div><div class="kpi-val" style="color:var(--amber)">${(r.cliques || []).length}</div><div class="kpi-note">pairs with ≥10 mutual sticky replies</div></div>
        <div class="kpi-tile"><div class="kpi-label">Top 5 Sticky Share</div><div class="kpi-val" style="color:var(--amber)">${ss.top5_share_pct ?? "—"}%</div><div class="kpi-note">top 10 control ${ss.top10_share_pct ?? "—"}% of ${fmtInt(ctx.manifest.totals.stickies)} stickies</div></div>
        <div class="kpi-tile"><div class="kpi-label">Peak 4h Sticky Window</div><div class="kpi-val" style="font-size:15px">${esc(ss.peak_4h_utc || "—")}</div><div class="kpi-note">${ss.peak_4h_pct ?? "—"}% of stickies (quiet: ${ss.quiet_4h_pct ?? "—"}%)</div></div>
        <div class="kpi-tile"><div class="kpi-label">Latest Weekly HHI</div><div class="kpi-val">${hhiLatest ? hhiLatest.hhi : "—"}</div><div class="kpi-note">top user ${hhiLatest ? hhiLatest.top_share + "%" : "—"} · &gt;1500 concentrated</div></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="modTabBar">
            <button class="seg-btn ${state.tab === "cliques" ? "active" : ""}" data-t="cliques">Reply Cliques (${(r.cliques || []).length})</button>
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
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">What Reply Cliques Reveal:</b> Pairs of accounts that repeatedly reply directly to each other inside high-visibility stickied threads.
            Watch for <b>balanced two-way loops</b> (e.g. 25⇄22 across 15+ distinct sticky threads), <b>high exclusivity %</b> (a large share of one user's sticky replies going to a single partner — often indicating coordinated thread-steering, sockpuppets, or recurring feuds), and <b>identical estimated timezones</b>.
          </div>
          <div id="clqStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
          <div class="table-wrap"><table class="data">
            <thead>
              <tr>
                <th>User A</th>
                <th>User B</th>
                <th class="num">Total Replies ↓</th>
                <th class="num">A→B ⇄ B→A</th>
                <th class="num">Shared Threads</th>
                <th class="num">% of A / B Sticky Replies</th>
                <th>Est. TZ Pair</th>
              </tr>
            </thead>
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
          renderItem: (c) => `<tr>
            <td>${authorHtml(c.a, c.tier_a)}</td>
            <td>${authorHtml(c.b, c.tier_b)}</td>
            <td class="num"><span class="sig-pill sig-power">${c.replies}</span></td>
            <td class="num mono muted">${c.a_to_b ?? "—"} ⇄ ${c.b_to_a ?? "—"}</td>
            <td class="num">${c.shared_threads ?? "—"}</td>
            <td class="num mono">${c.a_pct != null ? `${c.a_pct}% / ${c.b_pct}%` : "—"}</td>
            <td>${tzPill(c.tz_a)} <span class="muted">/</span> ${tzPill(c.tz_b)}</td>
          </tr>`,
        });
      } else {
        const privTot = Object.values(r.privilege_share || {}).reduce((a, x) => a + x, 0) || 1;
        const maxRemSrc = Math.max(1, ...Object.values(r.removal_sources || {}));
        const monopolists = r.top_sticky_monopolists || [];
        b.innerHTML = `
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">How to Read Shift Heatmap &amp; HHI:</b>
            The <b>7×24 UTC Shift Heatmap</b> shows when moderators actually pin posts — peak sticky activity hits <b>${esc(ss.peak_4h_utc || "—")} (${ss.peak_4h_pct ?? "—"}% of all stickies)</b> vs the overnight trough at <b>${esc(ss.quiet_4h_utc || "—")} (${ss.quiet_4h_pct ?? "—"}%)</b>.
            The <b>Herfindahl-Hirschman Index (HHI, 0–10,000)</b> measures how tightly sticky slots are monopolized by a few authors each week: <b>&lt;1,500</b> = broad contributor pool, <b>1,500–2,500</b> = concentrated inner circle, <b>&gt;2,500</b> = near-monopoly. Across all ${fmtInt(ss.unique_sticky_authors || 0)} users who ever got stickied, the <b>top 5 accounts alone hold ${ss.top5_share_pct ?? "—"}%</b> of all sticky slots.
          </div>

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

          <div class="grid-2" style="margin-bottom:14px">
            <div>
              <div class="kpi-label" style="margin-bottom:6px">Top 12 Sticky Monopolists (Driving HHI)</div>
              <div class="table-wrap"><table class="data">
                <thead><tr><th>User</th><th>Est. TZ</th><th class="num">Stickies ↓</th><th class="num">Site Sticky Share</th></tr></thead>
                <tbody>
                  ${monopolists
                    .map(
                      (m) => `<tr>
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

            <div style="display:flex;flex-direction:column;gap:14px">
              <div>
                <div class="kpi-label" style="margin-bottom:6px">Sticky Slot Share by Tier</div>
                ${[
                  ["mod", "var(--rose)"],
                  ["modpet", "var(--amber)"],
                  ["power", "var(--emerald)"],
                  ["shadow", "#c084fc"],
                  ["manip", "var(--violet)"],
                  ["shill", "var(--orange)"],
                  ["bot", "var(--cyan)"],
                  ["regular", "var(--muted)"],
                ]
                  .map(([t, col]) => {
                    const v = (r.privilege_share || {})[t] || 0;
                    if (!v && (t === "manip" || t === "bot")) return "";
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
                <div class="kpi-label" style="margin-bottom:6px">Removal Sources Breakdown</div>
                ${Object.entries(r.removal_sources || {})
                  .map(
                    ([src, cnt]) => `<div class="meter-row">
                      <div class="meter-label">${esc(src)}</div>
                      <div class="meter-track"><div class="meter-fill" style="width:${(100 * cnt) / maxRemSrc}%;background:var(--rose)"></div></div>
                      <div class="meter-val">${fmtInt(cnt)}</div>
                    </div>`
                  )
                  .join("")}
              </div>
            </div>
          </div>
        `;
        renderWeeklyHHIChart("modHhiChart", ctx.manifest.weekly_hhi || []);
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
