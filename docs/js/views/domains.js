// Domains & Extracted X (@handle) Ecosystem Intelligence

import { authorHtml, esc, fmtInt, mountInfiniteList, weekStripHtml, xHandleHtml } from "../api.js";
import { urlBind } from "./_ui.js";

export function createDomainsView(ctx, nav) {
  const state = {
    tab: "x_handles", // x_handles | domains | trends | shills
    query: "",
    sortBy: "posts",
    sortDir: -1,
  };
  let container = null;
  function getSubtabs() {
    return [
      { key: "x_handles", label: "Extracted X @Handles" },
      { key: "domains", label: "Top Domains" },
      { key: "trends", label: "Rising & Falling" },
      { key: "shills", label: "Single-Source & Topic Shills" },
    ];
  }
  function getActiveSubtab() { return state.tab; }
  function setSubtab(key) { state.tab = key; if (container) render(container); }

  function render(el) {
    container = el;
    const domData = ctx.manifest.domains || { media_summary: [], top_domains: [], top_x_handles: [] };
    const totPosts = ctx.manifest.totals.posts || 1;
    const xPosts = ctx.manifest.totals.x_posts || 0;
    const xHandlesCount = ctx.manifest.totals.unique_x_handles || 0;
    const uniqDomains = ctx.manifest.totals.unique_domains || 0;

    el.innerHTML = `
      <div class="view-header">
        <div>
          <h1 class="view-title">Domains &amp; X (@Handle) Intelligence</h1>
          <div class="view-sub">Where links come from: X/Twitter accounts, external domains, which sources are rising or fading, and single-source shills. Sticky counts are observed lower bounds.</div>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:14px">
        <div class="kpi-tile">
          <div class="kpi-label">X (Twitter) Posts w/ @Handle</div>
          <div class="kpi-val" style="color:var(--cyan)">${fmtInt(xPosts)}</div>
          <div class="kpi-note">${((100 * (domData.media_summary[0]?.posts || xPosts)) / totPosts).toFixed(1)}% of all site posts are X links</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Distinct X @Handles</div>
          <div class="kpi-val">${fmtInt(xHandlesCount)}</div>
          <div class="kpi-note">extracted from post URLs</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Distinct Link Domains</div>
          <div class="kpi-val">${fmtInt(uniqDomains)}</div>
          <div class="kpi-note">news, video, image hosts</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-label">Flagged Shills</div>
          <div class="kpi-val" style="color:var(--orange)">${fmtInt(ctx.manifest.totals.tier_counts?.shill || 0)}</div>
          <div class="kpi-note">pushing 1 domain, @handle, or topic</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <div class="card-title">Content Ecosystem Breakdown</div>
          <div class="card-sub">Share of total posts and observed sticky rate by media type</div>
        </div>
        ${domData.media_summary
          .map(
            (m) => `<div class="meter-row">
              <div class="meter-label" style="width:165px">${esc(m.category)}</div>
              <div class="meter-track"><div class="meter-fill" style="width:${m.share_pct * 2.2}%;background:var(--cyan)"></div></div>
              <div class="meter-val" style="width:185px">${m.share_pct}% (${fmtInt(m.posts)}) · <span style="color:var(--amber)">${m.sticky_pct}% st</span></div>
            </div>`
          )
          .join("")}
      </div>

      <div class="card">
        <div class="card-head">
          <div class="seg-bar" id="domTabBar">
            <button class="seg-btn ${state.tab === "x_handles" ? "active" : ""}" data-tab="x_handles">Extracted X @Handles (Top 80)</button>
            <button class="seg-btn ${state.tab === "domains" ? "active" : ""}" data-tab="domains">Top Domains (Top 80)</button>
            <button class="seg-btn ${state.tab === "trends" ? "active" : ""}" data-tab="trends">Rising &amp; Falling</button>
            <button class="seg-btn ${state.tab === "shills" ? "active" : ""}" data-tab="shills">Single-Source Feeders &amp; Shills</button>
          </div>
          <input id="domSearch" class="input" type="search" placeholder="Filter @handle / domain / user…" value="${esc(state.query)}" />
        </div>
        <div id="domTabBody"></div>
      </div>
    `;

    const renderBody = async () => {
      const tb = el.querySelector("#domTabBody");
      const q = state.query.trim().toLowerCase();

      if (state.tab === "x_handles") {
        let rows = domData.top_x_handles.filter(
          (x) => !q || x.handle.toLowerCase().includes(q) || x.top_author.toLowerCase().includes(q)
        );
        rows = [...rows].sort((a, b) => state.sortDir * ((a[state.sortBy] || 0) - (b[state.sortBy] || 0)));
        const dth = (k, lbl) => {
          const act = state.sortBy === k;
          const arr = act ? (state.sortDir === -1 ? " ↓" : " ↑") : "";
          return `<th class="num sortable ${act ? "sorted" : ""}" data-dsort="${k}">${lbl}${arr}</th>`;
        };
        tb.innerHTML = `<div id="domStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>X @Handle</th>
              ${dth("posts", "Posts")}
              ${dth("stickies", "Stickies")}
              ${dth("sticky_pct", "Sticky %")}
              ${dth("avg_score", "Avg Score")}
              ${dth("unique_authors", "PDW Submitters")}
              <th>Top PDW Submitter</th>
              ${dth("top_author_pct", "Top Pusher Share")}
            </tr>
          </thead>
          <tbody id="domTbody"></tbody>
        </table></div><div id="domSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: tb.querySelector("#domTbody"),
          sentinelEl: tb.querySelector("#domSentinel"),
          statusEl: tb.querySelector("#domStatus"),
          items: rows,
          pageSize: 40,
          renderItem: (x) => `<tr>
            <td class="mono">${xHandleHtml(x.handle)}</td>
            <td class="num">${fmtInt(x.posts)}</td>
            <td class="num">${x.stickies ? `<span style="color:var(--amber)">${fmtInt(x.stickies)}</span>` : "0"}</td>
            <td class="num">${x.sticky_pct >= 8 ? `<span class="sig-pill sig-power">${x.sticky_pct}%</span>` : x.sticky_pct + "%"}</td>
            <td class="num">${x.avg_score}</td>
            <td class="num">${fmtInt(x.unique_authors)}</td>
            <td>${authorHtml(x.top_author, x.top_author_tier)}</td>
            <td class="num">${x.top_author_pct >= 50 ? `<span class="sig-pill sig-shill">${x.top_author_pct}%</span>` : x.top_author_pct + "%"}</td>
          </tr>`,
        });
      } else if (state.tab === "domains") {
        let rows = domData.top_domains.filter(
          (d) => !q || d.domain.toLowerCase().includes(q) || d.top_author.toLowerCase().includes(q)
        );
        rows = [...rows].sort((a, b) => state.sortDir * ((a[state.sortBy] || 0) - (b[state.sortBy] || 0)));
        const dth = (k, lbl) => {
          const act = state.sortBy === k;
          const arr = act ? (state.sortDir === -1 ? " ↓" : " ↑") : "";
          return `<th class="num sortable ${act ? "sorted" : ""}" data-dsort="${k}">${lbl}${arr}</th>`;
        };
        tb.innerHTML = `<div id="domStatus" class="mono muted" style="font-size:11.5px;margin-bottom:8px"></div>
        <div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>Domain</th>
              <th>Category</th>
              ${dth("posts", "Posts")}
              ${dth("stickies", "Stickies")}
              ${dth("sticky_pct", "Sticky %")}
              ${dth("avg_score", "Avg Score")}
              ${dth("unique_authors", "Submitters")}
              <th>Top Submitter</th>
              ${dth("top_author_pct", "Top Share")}
            </tr>
          </thead>
          <tbody id="domTbody"></tbody>
        </table></div><div id="domSentinel" class="scroll-sentinel">Loading more…</div>`;
        mountInfiniteList({
          targetEl: tb.querySelector("#domTbody"),
          sentinelEl: tb.querySelector("#domSentinel"),
          statusEl: tb.querySelector("#domStatus"),
          items: rows,
          pageSize: 40,
          renderItem: (d) => `<tr>
            <td class="mono">${esc(d.domain)}</td>
            <td class="muted">${esc(d.category)}</td>
            <td class="num">${fmtInt(d.posts)}</td>
            <td class="num">${d.stickies ? `<span style="color:var(--amber)">${fmtInt(d.stickies)}</span>` : "0"}</td>
            <td class="num">${d.sticky_pct >= 10 ? `<span class="sig-pill sig-power">${d.sticky_pct}%</span>` : d.sticky_pct + "%"}</td>
            <td class="num">${d.avg_score}</td>
            <td class="num">${fmtInt(d.unique_authors)}</td>
            <td>${authorHtml(d.top_author, d.top_author_tier)}</td>
            <td class="num">${d.top_author_pct >= 50 ? `<span class="sig-pill sig-shill">${d.top_author_pct}%</span>` : d.top_author_pct + "%"}</td>
          </tr>`,
        });
      } else if (state.tab === "trends") {
        const tr = domData.trends || {};
        const months = tr.months || [];
        const fmtM = (arr) => (arr || []).map((m) => m.slice(5)).join("+");
        const tbl = (title, rows, isX) => `<div>
          <div class="kpi-label" style="margin-bottom:6px">${title}</div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>${isX ? "@Handle" : "Domain"}</th><th class="num">${fmtM(tr.prior_months)} avg</th><th class="num">${fmtM(tr.recent_months)}</th><th class="num">Total</th><th>Monthly posts</th></tr></thead>
            <tbody>${rows
              .filter((r) => !q || r.key.toLowerCase().includes(q))
              .slice(0, 25)
              .map(
                (r) => `<tr>
                  <td class="mono">${isX ? xHandleHtml(r.key) : esc(r.key)}</td>
                  <td class="num">${r.prior}</td>
                  <td class="num"><b>${r.recent}</b></td>
                  <td class="num muted">${fmtInt(r.total)}</td>
                  <td>${weekStripHtml(r.series, months)}</td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div></div>`;
        tb.innerHTML = `
          <div class="muted" style="font-size:11.5px;margin-bottom:10px">Posts per month: latest complete month vs the average of the two before it (sources with 40+ posts overall). Generic hosts (X, YouTube, image hosts) are excluded from domains. The current partial month is shown in the sparkline only.</div>
          <div class="grid-2" style="margin-bottom:14px">${tbl("Rising X accounts", tr.x_rising || [], true)}${tbl("Fading X accounts", tr.x_falling || [], true)}</div>
          <div class="grid-2">${tbl("Rising domains", tr.d_rising || [], false)}${tbl("Fading domains", tr.d_falling || [], false)}</div>
        `;
      } else {
        if (!ctx._loaded.authorTable || !ctx._loaded.reasons) {
          tb.innerHTML = `<div class="muted mono" style="padding:16px">Loading user shill profiles…</div>`;
          await Promise.all([ctx.ensureAuthorTable(), ctx.ensureReasons()]);
          if (state.tab !== "shills") return;
        }
        const reasons = ctx.reasonsMap || {};
        const shills = (ctx.authorTable || [])
          .filter(
            (a) =>
              a.shill_score >= 35 &&
              (ctx.isFullSpan() || (a.last_day >= ctx.span.from && a.first_day <= ctx.span.to)) &&
              (!q || a.author.toLowerCase().includes(q) || (a.shill_target || "").toLowerCase().includes(q))
          )
          .sort((a, b) => b.shill_score - a.shill_score || b.posts - a.posts);
        tb.innerHTML = `<div class="table-wrap"><table class="data">
          <thead>
            <tr>
              <th>Author</th>
              <th class="num">Shill Score</th>
              <th>Primary Target</th>
              <th class="num">Posts</th>
              <th class="num">Comments</th>
              <th class="num">Stickies</th>
              <th>Concentration Evidence</th>
            </tr>
          </thead>
          <tbody>
            ${shills
              .map(
                (a) => `<tr>
                  <td>${authorHtml(a.author, a.tier)}</td>
                  <td class="num"><span class="sig-pill sig-shill">${a.shill_score}</span></td>
                  <td class="mono">${esc(a.shill_target)}</td>
                  <td class="num">${fmtInt(a.posts)}</td>
                  <td class="num">${fmtInt(a.comments)}</td>
                  <td class="num">${fmtInt(a.stickies)}</td>
                  <td class="muted" style="font-size:11.5px">${esc(reasons[a.author]?.[1] || "")}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table></div>`;
      }
      tb.querySelectorAll("th[data-dsort]").forEach((hdr) => {
        hdr.addEventListener("click", () => {
          const k = hdr.dataset.dsort;
          if (state.sortBy === k) state.sortDir *= -1;
          else {
            state.sortBy = k;
            state.sortDir = -1;
          }
          renderBody();
        });
      });
    };

    el.querySelectorAll("#domTabBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.tab = b.dataset.tab;
        el.querySelectorAll("#domTabBar .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
        nav?.syncSubtabs?.();
        renderBody();
      });
    });
    el.querySelector("#domSearch").addEventListener("input", (e) => {
      state.query = e.target.value;
      renderBody();
    });

    renderBody();
  }

  const urlState = urlBind(state, { query: "s", sortBy: "s", sortDir: "n" });
  return { render, getUrlState: urlState.getUrlState, setUrlState: urlState.setUrlState, getSubtabs, getActiveSubtab, setSubtab };
}
