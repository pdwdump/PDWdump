// Cliques & Mod Ops: Clickable Reply Cliques (View Actual Mutual Comments!) + Expanded Shift Heatmap & HHI Dashboard (Top 25 Monopolists)

import { authorHtml, esc, fmtInt, mountInfiniteList, tzPill } from "../api.js";
import { heatmapHtml, renderWeeklyHHIChart } from "../charts.js";

export function createModsView(ctx, nav) {
  const state = {
    tab: "cliques", // cliques | ops
    selectedPair: null, // "UserA|UserB"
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
    const fmtHhi = (v) => (v == null ? "—" : v <= 1 ? Math.round(v * 10000) : Math.round(v));
    const hhiVals = (ctx.manifest.weekly_hhi || []).map((x) => (x.hhi <= 1 ? Math.round(x.hhi * 10000) : Math.round(x.hhi)));
    const meanHhi = hhiVals.length ? Math.round(hhiVals.reduce((a, x) => a + x, 0) / hhiVals.length) : "—";
    const peakHhi = hhiVals.length ? Math.max(...hhiVals) : "—";

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Cliques &amp; Mod Operations</h1>
          <div class="view-sub">Click any Reply Clique row to read their actual back-and-forth comments, or inspect 7×24 sticky shift patterns &amp; Top 25 HHI monopolists.</div>
        </div>
        <div style="display:flex;gap:6px">
          <button class="btn btn-sm" id="goModRosterBtn">View 24 Moderators →</button>
          <button class="btn btn-sm" id="goModpetsBtn">View Modpets →</button>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile"><div class="kpi-label">Top 10 Sticky Share</div><div class="kpi-val" style="color:var(--amber)">${ss.top10_share_pct ?? "—"}%</div><div class="kpi-note">control ${ss.top10_share_pct ?? "—"}% of ${fmtInt(ctx.manifest.totals.stickies)} stickies (top 25: ${ss.top25_share_pct ?? "—"}%)</div></div>
        <div class="kpi-tile"><div class="kpi-label">Peak vs Quiet 4h Window</div><div class="kpi-val" style="font-size:15px">${esc(ss.peak_4h_utc || "—")}</div><div class="kpi-note">${ss.peak_to_quiet_ratio ?? "—"}× busier than ${esc(ss.quiet_4h_utc || "—")}</div></div>
        <div class="kpi-tile"><div class="kpi-label">Mean / Peak Weekly HHI</div><div class="kpi-val">${meanHhi} / ${peakHhi}</div><div class="kpi-note">latest: ${hhiLatest ? fmtHhi(hhiLatest.hhi) : "—"} · &gt;1500 concentrated</div></div>
        <div class="kpi-tile"><div class="kpi-label">Weekday vs Weekend Stickies</div><div class="kpi-val">${ss.weekday_avg_stickies ?? "—"} / ${ss.weekend_avg_stickies ?? "—"}</div><div class="kpi-note">avg stickies per day of week · ${fmtInt(ss.unique_sticky_authors || 0)} unique authors</div></div>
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

    const drawCliqueDetail = async (detailEl) => {
      if (!state.selectedPair) {
        detailEl.innerHTML = "";
        return;
      }
      const [ua, ub] = state.selectedPair.split("|");
      detailEl.innerHTML = `<div class="clique-detail-box mono muted">Loading mutual comments between ${esc(ua)} and ${esc(ub)}…</div>`;
      const exMap = await ctx.ensureCliqueExchanges();
      const msgs = exMap?.[state.selectedPair] || [];
      detailEl.innerHTML = `
        <div class="clique-detail-box">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px">
            <div class="card-title">Direct Sticky-Thread Exchanges: ${esc(ua)} ⇄ ${esc(ub)} (${msgs.length} recent samples)</div>
            <button class="btn btn-sm" id="closeCliqueDetail">✕ Close</button>
          </div>
          ${
            msgs.length
              ? msgs
                  .map(
                    (m) => `<div class="evidence-item">
                      <div class="evidence-meta">
                        <span class="author-link" data-author="${esc(m.author)}"><b>${esc(m.author)}</b></span>
                        <span class="muted">→</span>
                        <span class="author-link" data-author="${esc(m.target)}">${esc(m.target)}</span>
                        <span class="sig-pill sig-ok">+${m.score} pts</span>
                        <span class="mono muted">${m.day}</span>
                        <span class="post-link muted" data-post-id="${m.post_id}" data-post-uuid="${esc(m.post_uuid || "")}" data-post-month="${m.month}">on: ${esc(m.post_title)}</span>
                      </div>
                      <div class="evidence-text">${esc(m.text)}</div>
                    </div>`
                  )
                  .join("")
              : `<div class="muted">No saved comment text for this pair.</div>`
          }
        </div>
      `;
      detailEl.querySelector("#closeCliqueDetail").addEventListener("click", () => {
        state.selectedPair = null;
        drawCliqueDetail(detailEl);
      });
    };

    const draw = () => {
      const b = el.querySelector("#modTabBody");
      if (state.tab === "cliques") {
        b.innerHTML = `
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">What Reply Cliques Reveal:</b> Pairs of accounts repeatedly replying directly to each other inside high-visibility stickied threads.
            <b>Click any row below</b> to load their actual back-and-forth comments (lazy-loaded on demand).
          </div>
          <div id="clqDetailWrap"></div>
          <div id="clqStatus" class="mono muted" style="font-size:11.5px;margin:8px 0"></div>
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
        const detailWrap = b.querySelector("#clqDetailWrap");
        mountInfiniteList({
          targetEl: b.querySelector("#clqTbody"),
          sentinelEl: b.querySelector("#clqSentinel"),
          statusEl: b.querySelector("#clqStatus"),
          items: r.cliques || [],
          pageSize: 45,
          renderItem: (c) => {
            const pk = `${c.a}|${c.b}`;
            return `<tr class="clickable" data-clique-pair="${esc(pk)}">
              <td>${authorHtml(c.a, c.tier_a)}</td>
              <td>${authorHtml(c.b, c.tier_b)}</td>
              <td class="num"><span class="sig-pill sig-power">${c.replies}</span></td>
              <td class="num mono muted">${c.a_to_b ?? "—"} ⇄ ${c.b_to_a ?? "—"}</td>
              <td class="num">${c.shared_threads ?? "—"}</td>
              <td class="num mono">${c.a_pct != null ? `${c.a_pct}% / ${c.b_pct}%` : "—"}</td>
              <td>${tzPill(c.tz_a)} <span class="muted">/</span> ${tzPill(c.tz_b)}</td>
            </tr>`;
          },
        });
        b.querySelector("#clqTbody").addEventListener("click", (e) => {
          if (e.target.closest(".author-link")) return;
          const tr = e.target.closest("tr[data-clique-pair]");
          if (!tr) return;
          state.selectedPair = tr.dataset.cliquePair;
          drawCliqueDetail(detailWrap);
          detailWrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
        if (state.selectedPair) drawCliqueDetail(detailWrap);
      } else {
        const privTot = Object.values(r.privilege_share || {}).reduce((a, x) => a + x, 0) || 1;
        const maxRemSrc = Math.max(1, ...Object.values(r.removal_sources || {}));
        const monopolists = r.top_sticky_monopolists || [];
        b.innerHTML = `
          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:12px;line-height:1.5;color:var(--ink-soft)">
            <b style="color:var(--ink)">Shift Heatmap &amp; Editorial Concentration (HHI):</b>
            Out of <b>${fmtInt(ss.unique_sticky_authors || 0)}</b> users who ever received a sticky, the <b>#1 account holds ${ss.top1_share_pct ?? "—"}%</b>, the <b>top 5 control ${ss.top5_share_pct ?? "—"}%</b>, the <b>top 10 control ${ss.top10_share_pct ?? "—"}%</b>, and the <b>top 25 control ${ss.top25_share_pct ?? "—"}%</b> of all ${fmtInt(ctx.manifest.totals.stickies)} stickies.
            Mod pinning peaks during <b>${esc(ss.peak_4h_utc || "—")} (${ss.peak_4h_pct ?? "—"}%)</b> — <b>${ss.peak_to_quiet_ratio ?? "—"}×</b> higher than the overnight trough at <b>${esc(ss.quiet_4h_utc || "—")} (${ss.quiet_4h_pct ?? "—"}%)</b>.
            Weekly <b>HHI (0–10,000)</b> averages <b>${meanHhi}</b> (peaking at <b>${peakHhi}</b>): &lt;1,500 = diverse, 1,500–2,500 = concentrated inner circle, &gt;2,500 = near-monopoly.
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
              <div class="kpi-label" style="margin-bottom:6px">Top 25 Sticky Monopolists (Control ${ss.top25_share_pct ?? "—"}% of All Stickies)</div>
              <div class="table-wrap"><table class="data">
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
