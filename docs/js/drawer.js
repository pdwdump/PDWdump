// Slide-over Evidence Drawer:
// 1. User Dossier: auto-loads All-Time Most Upvoted Comments + Top Posts + Domains/@X + Ban/Silent state + 24h Clock + SQLite drill-down
// 2. Post Dossier: auto-loads monthly SQLite snapshots, fast comment vote-bombs & thread comments + working UUID link

import {
  agePill,
  endStateBadge,
  esc,
  fmtBytes,
  fmtDurMin,
  fmtInt,
  fmtMb,
  fmtTs,
  loadAuthorTop,
  loadXRundown,
  xHandleHtml,
  openMonthDbRange,
  postExternalUrl,
  privPill,
  tzPill,
  weekStripHtml,
} from "./api.js";
import { destroyChart, renderCircadianChart, renderCompareCircadianChart, renderPostCurveChart } from "./charts.js";

const backdrop = () => document.getElementById("drawerBackdrop");
const drawer = () => document.getElementById("evidenceDrawer");
const titleEl = () => document.getElementById("drawerTitle");
const bodyEl = () => document.getElementById("drawerBody");

let ctxRef = null;
let drawerSeq = 0;
// What the drawer is showing, as a URL token (u:name, x:handle, p:id:month:uuid); null when closed.
let drawerLink = null;
export function getDrawerLink() {
  return drawerLink;
}
function setDrawerLink(v) {
  drawerLink = v;
  window.dispatchEvent(new Event("pdw:state"));
}

export function initDrawer(ctx) {
  ctxRef = ctx;
  document.getElementById("drawerClose").addEventListener("click", closeDrawer);
  backdrop().addEventListener("click", closeDrawer);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });
}

export function closeDrawer() {
  drawerSeq++;
  destroyChart("drawerCircadian");
  destroyChart("drawerCompareClock");
  destroyChart("drawerPostCurve");
  backdrop().classList.add("hidden");
  drawer().classList.add("hidden");
  drawer().classList.remove("compare-mode");
  document.body.classList.remove("drawer-open");
  if (drawerLink) setDrawerLink(null);
}

function openShell(titleHtml, compare = false, showCopy = true) {
  titleEl().innerHTML = showCopy
    ? `${titleHtml} <button type="button" class="copy-link-btn" data-copy-hash="__CURRENT__" title="Copy shareable link">🔗</button>`
    : titleHtml;
  drawer().classList.toggle("compare-mode", !!compare);
  backdrop().classList.remove("hidden");
  drawer().classList.remove("hidden");
  document.body.classList.add("drawer-open");
}

export async function openAuthorDrawer(authorName) {
  const mySeq = ++drawerSeq;
  setDrawerLink(`u:${authorName}`);
  let prof = ctxRef.authorMap.get(authorName);
  if (!prof && ctxRef.getAuthorProfile) {
    openShell(`<span>${esc(authorName)}</span>`);
    bodyEl().innerHTML = `<div class="boot-loader"><div class="spinner"></div><div class="mono muted">Loading user profile…</div></div>`;
    prof = await ctxRef.getAuthorProfile(authorName);
    if (mySeq !== drawerSeq) return;
  }
  const months = ctxRef.manifest.months;
  const defaultMonth = prof?.last_day ? prof.last_day.slice(0, 7) : months[months.length - 1];

  if (!prof) {
    openShell(`
      <span>${esc(authorName)}</span>
      <span class="pill pill-regular">low-volume</span>
      <a class="btn btn-sm" href="https://patriots.win/u/${encodeURIComponent(authorName)}" target="_blank" rel="noopener">patriots.win ↗</a>
    `);
    bodyEl().innerHTML = `
      <p class="muted">This account was below the global profiling threshold (&lt;2 posts and &lt;5 comments). You can inspect their monthly rows via HTTP Range SQLite below.</p>
      ${sqliteAuthorLoaderHtml(authorName, months, defaultMonth)}
    `;
    wireSqliteAuthorLoader(authorName);
    return;
  }

  openShell(`
    <span class="ud-name">${esc(prof.author)}</span>
    ${privPill(prof.tier)}
    ${endStateBadge(prof.end_state, prof.gone_days, prof.gone_hours)}
  `, false, false);

  const scoreCards = [
    { label: "Bot", val: prof.bot_score || 0, cls: "sig-bot", col: "var(--cyan)", reasons: prof.bot_reasons },
    { label: "Removals", val: prof.rem_score || 0, cls: "sig-mod", col: "var(--rose)", reasons: prof.rem_reasons },
    { label: "Shill", val: prof.shill_score || 0, cls: "sig-shill", col: "var(--orange)", reasons: prof.shill_reasons },
    { label: "Burner", val: prof.burner_score || 0, cls: "sig-vote", col: "var(--violet)", reasons: prof.burner_reasons },
    { label: "VIP", val: prof.power_score || 0, cls: "sig-power", col: "var(--amber)", reasons: prof.power_reasons },
  ];

  // Insight-derived evidence (repost races, raid scripts, evasion chains)
  const insightReasons = [];
  if (prof.later_attempts) {
    insightReasons.push({
      tag: "Reposts",
      cls: "sig-power",
      text: `reposted ${fmtInt(prof.later_attempts)} stories someone else posted first; got the sticky over a live original ${fmtInt(prof.later_wins)}×`,
    });
  }
  if (prof.passed_over) {
    insightReasons.push({ tag: "Reposts", cls: "sig-power", text: `posted first ${fmtInt(prof.passed_over)}× but the sticky went to a later repost` });
  }
  if (prof.campaigns?.length) {
    insightReasons.push({ tag: "Campaign", cls: "sig-mod", text: `posted raid script(s) shared across accounts (campaign #${prof.campaigns.map((c) => c + 1).join(", #")})` });
  }
  if (prof.chain != null) {
    insightReasons.push({ tag: "Chain", cls: "sig-mod", text: `link in ban-evasion chain #${prof.chain + 1} (see Campaigns & Evasion)` });
  }

  const allReasons = [
    ...insightReasons,
    ...scoreCards.flatMap((s) => (s.reasons || []).map((r) => ({ tag: s.label, cls: s.cls, text: r }))),
  ];

  const extraTags = (prof.tags || []).filter((t) => t !== prof.tier);
  const metaParts = [
    prof.joined ? agePill(prof.joined) : "",
    prof.tz ? tzPill(prof.tz) : "",
    `<span class="mono muted" style="font-size:11px">${prof.first_day} → ${prof.last_day} (${prof.lifespan_days}d)</span>`,
  ].filter(Boolean);

  const telemetryRows = [
    ["Entropy / Sleep gap", `${prof.entropy} · ${prof.sleep_gap}h`],
    ["Busiest 10h block", `${prof.shift_pct || 0}% of actions`],
    ["Fast <60s cmts", prof.fast_cmts ? `${fmtInt(prof.fast_cmts)} (${prof.fast_rate || 0}%)` : "0"],
    ["Repeat / Edited", `${prof.dup_pct || 0}% rep · ${prof.edit_pct || 0}% ed`],
  ];
  if (prof.avg_cmt_len) telemetryRows.push(["Avg comment len", `${fmtInt(prof.avg_cmt_len)} chars`]);

  bodyEl().innerHTML = `
    <!-- Clean Identity & Primary Action Bar -->
    <div class="ud-bar">
      <div class="ud-meta">
        ${extraTags.map((t) => privPill(t)).join("")}
        ${metaParts.join("")}
      </div>
      <div class="ud-actions">
        <button type="button" class="btn-compare" id="drawerCompareBtn" title="Compare this account side-by-side with another user">⇄ Compare…</button>
        <a class="btn btn-sm" href="https://patriots.win/u/${encodeURIComponent(prof.author)}" target="_blank" rel="noopener">patriots.win ↗</a>
        <button type="button" class="copy-link-btn" data-copy-hash="__CURRENT__" title="Copy shareable link to this user">🔗</button>
      </div>
    </div>
    <div id="drawerCmpSlot"></div>

    <!-- Balanced 4-Stat Ribbon -->
    <div class="ud-stats">
      <div class="ud-stat">
        <div class="ud-stat-lbl">Posts</div>
        <div class="ud-stat-val">${fmtInt(prof.posts)}${prof.stickies ? ` <span style="color:var(--amber);font-size:13px">(${fmtInt(prof.stickies)}★)</span>` : ""}</div>
        <div class="ud-stat-sub">${prof.sticky_pct}% sticky${prof.lift ? ` · ${prof.lift}× lift` : ""}</div>
      </div>
      <div class="ud-stat">
        <div class="ud-stat-lbl">Comments</div>
        <div class="ud-stat-val">${fmtInt(prof.comments)}</div>
        <div class="ud-stat-sub">${prof.cmts_per_day}/d · avg ${prof.avg_cmt_score} pt${prof.zero_pct != null ? ` · ${prof.zero_pct}% 0pt` : ""}</div>
      </div>
      <div class="ud-stat">
        <div class="ud-stat-lbl">Removals</div>
        <div class="ud-stat-val" style="color:${prof.rem_rate >= 10 ? "var(--rose)" : "var(--ink)"}">${fmtInt(prof.removed)} <span class="muted" style="font-size:12px">${prof.rem_rate}%</span></div>
        <div class="ud-stat-sub">${fmtInt(prof.nuked)} nuked · ${fmtInt(prof.filter_rem || 0)} filtered</div>
      </div>
      <div class="ud-stat">
        <div class="ud-stat-lbl">Cadence</div>
        <div class="ud-stat-val">${prof.actions_per_day}<span class="muted" style="font-size:12px">/d</span></div>
        <div class="ud-stat-sub">${fmtInt(prof.active_days)} active days · ${fmtInt(prof.threads || 0)} threads</div>
      </div>
    </div>

    <!-- Unified Compact Forensic Signal Meters + Triggered Indicators -->
    <div class="ud-panel">
      <div class="ud-meters">
        ${scoreCards
          .map((s) => {
            const hot = s.val >= 35;
            return `<div class="ud-meter ${hot ? "hot" : ""}">
              <div class="ud-meter-top">
                <span class="ud-meter-lbl">${s.label}</span>
                <span class="ud-meter-num" style="color:${hot ? s.col : "var(--muted)"}">${s.val}</span>
              </div>
              <div class="ud-meter-track"><div class="ud-meter-fill" style="width:${Math.min(100, s.val)}%;background:${hot ? s.col : "var(--border-strong)"}"></div></div>
            </div>`;
          })
          .join("")}
      </div>
      ${
        allReasons.length
          ? `<div class="ud-reasons">
              ${allReasons
                .map((r) => `<div class="ud-reason-row"><span class="sig-pill ${r.cls}">${esc(r.tag)}</span><span>${esc(r.text)}</span></div>`)
                .join("")}
            </div>`
          : ""
      }
    </div>

    <!-- Compact Split Activity Card (24h Clock + Weekly Strip & Telemetry side-by-side) -->
    <div class="ud-panel ud-activity-grid">
      <div>
        <div class="ud-sec-lbl">24h UTC Activity Clock</div>
        <div class="ud-clock-box"><canvas id="drawerCircadian"></canvas></div>
      </div>
      <div class="ud-telemetry">
        <div class="ud-sec-lbl">Weekly Pulse</div>
        <div style="margin-bottom:8px">${weekStripHtml(prof.weekly, ctxRef.manifest.weeks)}</div>
        <div class="ud-kv-list">
          ${telemetryRows.map(([k, v]) => `<div class="ud-kv"><span class="muted">${k}</span><span class="mono">${v}</span></div>`).join("")}
        </div>
      </div>
    </div>

    <!-- Tabbed Evidence (Top Comments, Top Posts, Removed, Domains/@X) -->
    <div class="card" style="margin-bottom:12px" id="drawerAuthorTopCard">
      <div class="mono muted" style="font-size:12px;padding:12px 0;text-align:center">Loading pre-sharded comment &amp; removal history…</div>
    </div>
  `;

  renderCircadianChart("drawerCircadian", prof.hours_24);

  document.getElementById("drawerCompareBtn")?.addEventListener("click", () => {
    const slot = document.getElementById("drawerCmpSlot");
    if (!slot) return;
    if (slot.innerHTML) {
      slot.innerHTML = "";
      return;
    }
    slot.innerHTML = `
      <div class="cmp-picker">
        <span class="mono muted" style="font-size:11.5px">Compare <b>${esc(prof.author)}</b> with:</span>
        <input id="cmpInput" class="input" type="search" placeholder="Type second username…" style="flex:1;min-width:180px" autocomplete="off" />
        <button type="button" class="btn btn-sm" id="cmpCancel">Cancel</button>
        <div id="cmpAc" class="cmp-ac hidden"></div>
      </div>`;
    const inp = slot.querySelector("#cmpInput");
    const ac = slot.querySelector("#cmpAc");
    slot.querySelector("#cmpCancel").addEventListener("click", () => { slot.innerHTML = ""; });
    inp.focus();
    inp.addEventListener("input", async () => {
      const q = inp.value.trim().toLowerCase();
      if (!q) { ac.classList.add("hidden"); return; }
      if (!ctxRef._loaded.authorTable) {
        ac.innerHTML = `<div class="qs-item muted">Loading users…</div>`;
        ac.classList.remove("hidden");
        await ctxRef.ensureAuthorTable();
      }
      const list = [];
      for (let i = 0; i < ctxRef.authorTable.length && list.length < 10; i++) {
        const u = ctxRef.authorTable[i];
        if (u.author !== prof.author && u.author.toLowerCase().includes(q)) list.push(u);
      }
      ac.innerHTML = list.length
        ? list.map((u) => `<div class="qs-item" data-pick="${esc(u.author)}"><span><b>${esc(u.author)}</b> ${privPill(u.tier)}</span><span>${endStateBadge(u.end_state, u.gone_days, u.gone_hours)}</span></div>`).join("")
        : `<div class="qs-item muted">No matching user</div>`;
      ac.classList.remove("hidden");
    });
    ac.addEventListener("click", (e) => {
      const row = e.target.closest("[data-pick]");
      if (row) openCompareDrawer(prof.author, row.dataset.pick);
    });
  });

  // Auto-load pre-indexed top comments & top posts immediately!
  try {
    const topData = await loadAuthorTop(prof.b, prof.author);
    if (mySeq !== drawerSeq) return;
    renderAuthorTopSection(document.getElementById("drawerAuthorTopCard"), topData);
  } catch (err) {
    if (mySeq !== drawerSeq) return;
    document.getElementById("drawerAuthorTopCard").innerHTML =
      `<div class="muted mono" style="font-size:12px">Could not load top-comment bucket: ${esc(err.message)}</div>`;
  }
}

function renderAuthorTopSection(cardEl, topData) {
  if (!cardEl || !topData) {
    if (cardEl) cardEl.innerHTML = `<div class="muted">No pre-indexed comments/posts available.</div>`;
    return;
  }
  const topCmts = topData.top_comments || [];
  const remCmts = topData.removed_comments || [];
  const topPosts = topData.top_posts || [];
  const doms = topData.top_domains || [];
  const xhs = topData.top_x_handles || [];
  const rep = topData.repeat_sample;

  let tab = topCmts.length ? "cmts" : topPosts.length ? "posts" : "removed";

  const draw = () => {
    cardEl.innerHTML = `
      <div class="card-head">
        <div class="seg-bar" id="authorTopTabBar">
          <button class="seg-btn ${tab === "cmts" ? "active" : ""}" data-t="cmts">Top Comments (${topCmts.length})</button>
          <button class="seg-btn ${tab === "posts" ? "active" : ""}" data-t="posts">Top Posts (${topPosts.length})</button>
          ${remCmts.length ? `<button class="seg-btn ${tab === "removed" ? "active" : ""}" data-t="removed">Removed / Nuked (${remCmts.length})</button>` : ""}
          ${doms.length || xhs.length ? `<button class="seg-btn ${tab === "sources" ? "active" : ""}" data-t="sources">Domains &amp; @X</button>` : ""}
        </div>
      </div>
      ${
        rep
          ? `<div class="evidence-item" style="border-color:rgba(34,211,238,0.35);margin-bottom:10px">
               <div class="evidence-meta"><span class="sig-pill sig-bot">Boilerplate Repeated ${rep.count}×</span></div>
               <div class="evidence-text">${esc(rep.text)}</div>
             </div>`
          : ""
      }
      <div id="authorTopTabBody"></div>
    `;

    const tb = cardEl.querySelector("#authorTopTabBody");
    if (tab === "cmts") {
      tb.innerHTML = topCmts.length
        ? topCmts
            .map(
              (c) => `<div class="evidence-item">
                <div class="evidence-meta">
                  <span class="sig-pill sig-ok">+${fmtInt(c.score)} pts</span>
                  <span class="mono muted">${c.day}</span>
                  <span class="post-link muted" data-post-id="${c.post_id}" data-post-uuid="${esc(c.post_uuid || "")}" data-post-month="${c.month}">on: ${esc(c.post_title || "#" + c.post_id)}</span>
                </div>
                <div class="evidence-text">${esc(c.text)}</div>
              </div>`
            )
            .join("")
        : `<div class="muted">No non-removed comments with text recorded for this user.</div>`;
    } else if (tab === "posts") {
      tb.innerHTML = topPosts.length
        ? `<div class="table-wrap"><table class="data">
            <thead><tr><th>Post</th><th class="num">Date</th><th class="num">Score</th><th class="num">Cmts</th></tr></thead>
            <tbody>
              ${topPosts
                .map(
                  (p) => `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${p.month}">
                    <td><span class="post-link">${esc(p.title)}</span> ${p.is_stickied ? '<span class="sig-pill sig-power">sticky</span>' : ""}<div class="mono muted" style="font-size:10.5px">${esc(p.domain || "self")}${p.x_handle ? ` · ${xHandleHtml(p.x_handle)}` : ""}</div></td>
                    <td class="num muted">${p.day}</td>
                    <td class="num">${fmtInt(p.score)}</td>
                    <td class="num">${fmtInt(p.comments)}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table></div>`
        : `<div class="muted">No posts recorded for this user.</div>`;
    } else if (tab === "removed") {
      tb.innerHTML = remCmts.length
        ? remCmts
            .map(
              (c) => `<div class="evidence-item">
                <div class="evidence-meta">
                  <span class="sig-pill sig-mod">${esc(c.source)}</span>
                  <span class="mono muted">score ${c.score} · ${c.day}</span>
                  <span class="post-link muted" data-post-id="${c.post_id}" data-post-uuid="${esc(c.post_uuid || "")}" data-post-month="${c.month}">on: ${esc(c.post_title || "#" + c.post_id)}</span>
                </div>
                ${c.text ? `<div class="evidence-text">${esc(c.text)}</div>` : `<div class="muted" style="font-size:11.5px;font-style:italic">[text blanked by server before scrape]</div>`}
              </div>`
            )
            .join("")
        : `<div class="muted">No removed comments logged for this user.</div>`;
    } else {
      tb.innerHTML = `<div class="grid-2">
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Top Linked Domains</div>
          ${doms.length ? doms.map((d) => `<div class="meter-row"><div class="meter-label">${esc(d.d)}</div><div class="meter-val">${fmtInt(d.n)} posts</div></div>`).join("") : '<div class="muted">None</div>'}
        </div>
        <div>
          <div class="kpi-label" style="margin-bottom:6px">Top Linked X (@handles)</div>
          ${xhs.length ? xhs.map((x) => `<div class="meter-row"><div class="meter-label">${xHandleHtml(x.h)}</div><div class="meter-val">${fmtInt(x.n)} posts</div></div>`).join("") : '<div class="muted">None</div>'}
        </div>
      </div>`;
    }

    cardEl.querySelectorAll("#authorTopTabBar .seg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        tab = b.dataset.t;
        draw();
      });
    });
  };

  draw();
}

function sqliteAuthorLoaderHtml(authorName, months, defaultMonth) {
  const shardMap = new Map((ctxRef.manifest.shards || []).map((s) => [s.month, s]));
  const opts = [...months]
    .reverse()
    .map((m) => {
      const sz = shardMap.get(m)?.size_bytes;
      return `<option value="${m}" ${m === defaultMonth ? "selected" : ""}>${m} (${fmtMb(sz)})</option>`;
    })
    .join("");
  return `
    <div class="card">
      <div class="card-head">
        <div>
          <div class="card-title">Monthly Archive &amp; Removals (SQLite Range Query)</div>
          <div class="card-sub">Queries monthly posts &amp; comments over HTTP Range requests (~50–150 KB instead of full shard).</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
        <select id="drawerAuthorMonth" class="input">${opts}</select>
        <button id="drawerLoadAuthorSql" class="btn btn-sm">Load Month</button>
        <span id="drawerSqlStatus" class="mono muted" style="font-size:11.5px"></span>
      </div>
      <div id="drawerAuthorSqlOut"></div>
    </div>
  `;
}

function wireSqliteAuthorLoader(authorName) {
  const btn = document.getElementById("drawerLoadAuthorSql");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const ym = document.getElementById("drawerAuthorMonth").value;
    const status = document.getElementById("drawerSqlStatus");
    const out = document.getElementById("drawerAuthorSqlOut");
    btn.disabled = true;
    status.textContent = `Opening ${ym}.sqlite…`;
    try {
      const dbh = await openMonthDbRange(ym, (rec, tot) => {
        status.textContent = tot
          ? `Downloading ${ym}.sqlite (${Math.round((100 * rec) / tot)}%)…`
          : `Downloading ${ym}.sqlite (${fmtMb(rec)})…`;
      });
      status.textContent = `Querying ${ym} (${dbh.mode === "range" ? "HTTP Range" : "full shard"})…`;

      const postsRows = await dbh.query(
        `SELECT id, uuid, title, domain, created_ms, peak_score, peak_comments, is_stickied, is_removed
         FROM posts WHERE author = ? ORDER BY peak_score DESC LIMIT 25`,
        [authorName]
      );
      const cmtsRows = await dbh.query(
        `SELECT c.id, c.post_id, p.uuid AS post_uuid, p.title AS post_title, c.score, c.created_ms,
                c.is_removed, c.removal_source, c.raw_content
         FROM comments c
         LEFT JOIN posts p ON p.id = c.post_id
         WHERE c.author = ? AND (c.raw_content IS NOT NULL OR c.is_removed = 1)
         ORDER BY c.is_removed DESC, c.score DESC LIMIT 30`,
        [authorName]
      );
      const bytesUsed = await dbh.getBytesRead();
      const modeTag = dbh.mode === "range" ? ` · Range ${fmtBytes(bytesUsed)}` : "";

      status.textContent = `${postsRows.length} posts · ${cmtsRows.length} notable/removed comments${modeTag}`;
      out.innerHTML = `
        <div class="kpi-label" style="margin:8px 0 6px">Posts in ${ym} (${postsRows.length})</div>
        ${
          postsRows.length
            ? `<div class="table-wrap"><table class="data">
                <thead><tr><th>Title</th><th class="num">Score</th><th class="num">Cmts</th><th>Flags</th></tr></thead>
                <tbody>
                  ${postsRows
                    .map(
                      (p) => `<tr class="clickable" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid || "")}" data-post-month="${ym}">
                        <td><span class="post-link">${esc(p.title)}</span><div class="mono muted" style="font-size:10.5px">${fmtTs(p.created_ms)} · ${esc(p.domain || "")}</div></td>
                        <td class="num">${fmtInt(p.peak_score)}</td>
                        <td class="num">${fmtInt(p.peak_comments)}</td>
                        <td>${p.is_stickied ? '<span class="sig-pill sig-power">sticky</span>' : ""} ${p.is_removed ? '<span class="sig-pill sig-mod">removed</span>' : ""}</td>
                      </tr>`
                    )
                    .join("")}
                </tbody>
              </table></div>`
            : `<div class="muted" style="font-size:12px">No posts in ${ym}.</div>`
        }

        <div class="kpi-label" style="margin:14px 0 6px">Removed &amp; High-Signal Comments in ${ym} (${cmtsRows.length})</div>
        ${
          cmtsRows.length
            ? cmtsRows
                .map(
                  (c) => `<div class="evidence-item">
                    <div class="evidence-meta">
                      <span class="mono muted">${fmtTs(c.created_ms)}</span>
                      <span class="mono">score ${c.score}</span>
                      ${c.is_removed ? `<span class="sig-pill sig-mod">${esc(c.removal_source || "removed")}</span>` : ""}
                      <span class="post-link muted" data-post-id="${c.post_id}" data-post-uuid="${esc(c.post_uuid || "")}" data-post-month="${ym}">on: ${esc((c.post_title || "#" + c.post_id).slice(0, 70))}</span>
                    </div>
                    <div class="evidence-text">${esc(c.raw_content || (c.is_removed ? "[body scrubbed by site upon removal]" : "[text trimmed]"))}</div>
                  </div>`
                )
                .join("")
            : `<div class="muted" style="font-size:12px">No removed or ≥30-pt comments in ${ym}.</div>`
        }
      `;
    } catch (err) {
      status.textContent = `Error: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });
}

export async function openHandleDrawer(handle) {
  const mySeq = ++drawerSeq;
  const h = String(handle || "").replace(/^@/, "");
  setDrawerLink(`x:${h}`);
  openShell(`<span>@${esc(h)}</span><span class="muted mono" style="font-size:11.5px">X account · rundown of posts linking it</span>`);
  bodyEl().innerHTML = `<div class="boot-loader"><div class="spinner"></div><div class="mono muted">Loading @${esc(h)}…</div></div>`;
  let rd = null;
  try {
    rd = await loadXRundown(h);
  } catch (err) {
    if (mySeq !== drawerSeq) return;
    bodyEl().innerHTML = `<div class="callout caveat">Couldn't load this handle: ${esc(err.message)}</div>`;
    return;
  }
  if (mySeq !== drawerSeq) return;
  if (!rd) {
    bodyEl().innerHTML = `<div class="callout">Fewer than 3 posts on the site link to <b>@${esc(h)}</b>, so there is no rundown for it.</div>`;
    return;
  }
  const months = Object.keys(rd.months).sort();
  const maxM = Math.max(...months.map((m) => rd.months[m]), 1);
  const postRow = (p) => `<tr>
      <td class="mono muted" style="font-size:11px;white-space:nowrap">${esc(p.day.slice(5))}</td>
      <td><span class="post-link" data-post-id="${p.id}" data-post-uuid="${esc(p.uuid)}" data-post-month="${p.month}">${esc(p.title || "#" + p.id)}</span>${p.sticky ? ' <span class="sig-pill sig-power">sticky</span>' : ""}${p.removed ? ' <span class="sig-pill sig-mod">removed</span>' : ""}</td>
      <td><span class="author-link" data-author="${esc(p.author)}">${esc(p.author)}</span> ${privPill(p.tier)}</td>
      <td class="num">${fmtInt(p.score)}</td>
      <td class="num">${fmtInt(p.cmts)}</td>
    </tr>`;
  const top = rd.authors[0];
  bodyEl().innerHTML = `
    <div class="grid-4" style="margin-bottom:12px">
      <div class="kpi-tile"><div class="kpi-label">Posts linking it</div><div class="kpi-val">${fmtInt(rd.posts)}</div><div class="kpi-note">${esc(rd.first_day)} → ${esc(rd.last_day)}</div></div>
      <div class="kpi-tile"><div class="kpi-label">Observed stickies</div><div class="kpi-val" style="color:var(--amber)">${fmtInt(rd.stickies)}</div><div class="kpi-note">${rd.sticky_pct}% · ${rd.sticky_x_site}× site rate</div></div>
      <div class="kpi-tile"><div class="kpi-label">Score</div><div class="kpi-val">${fmtInt(rd.med_score)}</div><div class="kpi-note">median · avg ${rd.avg_score}</div></div>
      <div class="kpi-tile"><div class="kpi-label">Posters</div><div class="kpi-val">${fmtInt(rd.unique_authors)}</div><div class="kpi-note">top: ${esc(top.author)} (${Math.round((100 * top.posts) / rd.posts)}%)</div></div>
    </div>
    <div class="card" style="margin-bottom:12px">
      <div class="card-head"><div class="card-title">Posts per month</div></div>
      ${months
        .map(
          (m) => `<div class="meter-row"><div class="meter-label mono">${esc(m)}</div><div style="flex:1;margin:0 10px;background:var(--surface-2);border-radius:3px;height:8px"><div style="width:${((100 * rd.months[m]) / maxM).toFixed(1)}%;height:8px;border-radius:3px;background:var(--cyan)"></div></div><div class="meter-val">${fmtInt(rd.months[m])}</div></div>`
        )
        .join("")}
    </div>
    <div class="card" style="margin-bottom:12px">
      <div class="card-head"><div class="card-title">Who posts it</div><div class="card-sub">Top ${rd.authors.length} of ${fmtInt(rd.unique_authors)} posters</div></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>User</th><th class="num">Posts</th><th class="num">Share</th><th class="num">Stickied</th></tr></thead><tbody>
      ${rd.authors
        .map(
          (a) => `<tr><td><span class="author-link" data-author="${esc(a.author)}">${esc(a.author)}</span> ${privPill(a.tier)}</td><td class="num">${fmtInt(a.posts)}</td><td class="num">${((100 * a.posts) / rd.posts).toFixed(1)}%</td><td class="num">${a.stickies ? fmtInt(a.stickies) : "—"}</td></tr>`
        )
        .join("")}
      </tbody></table></div>
    </div>
    <div class="card" style="margin-bottom:12px">
      <div class="card-head"><div class="card-title">Top posts</div><div class="card-sub">Highest-scoring posts linking @${esc(h)}</div></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>Day</th><th>Post</th><th>By</th><th class="num">Score</th><th class="num">Cmts</th></tr></thead><tbody>${rd.top_posts.map(postRow).join("")}</tbody></table></div>
    </div>
    <div class="card">
      <div class="card-head"><div class="card-title">Most recent</div></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>Day</th><th>Post</th><th>By</th><th class="num">Score</th><th class="num">Cmts</th></tr></thead><tbody>${rd.recent_posts.map(postRow).join("")}</tbody></table></div>
    </div>
  `;
}

export async function openPostDrawer(postInfo) {
  const mySeq = ++drawerSeq;
  const ym =
    postInfo.month ||
    (postInfo.day ? postInfo.day.slice(0, 7) : ctxRef.manifest.months[ctxRef.manifest.months.length - 1]);

  setDrawerLink(`p:${postInfo.id}:${ym}:${postInfo.uuid || ""}`);
  const extUrl = postExternalUrl(postInfo.uuid);
  openShell(`
    <span>Post #${postInfo.id}</span>
    <span id="drawerPostStickyBadge">${postInfo.is_stickied || postInfo.curve ? '<span class="sig-pill sig-power">sticky</span>' : ""}</span>
    <a id="drawerPostExtLink" class="btn btn-sm ${extUrl ? "" : "hidden"}" href="${esc(extUrl)}" target="_blank" rel="noopener">patriots.win ↗</a>
  `);

  bodyEl().innerHTML = `
    <div style="margin-bottom:12px">
      <div id="drawerPostTitle" style="font-size:15px;font-weight:600;margin-bottom:4px">${esc(postInfo.title || "Loading thread…")}</div>
      <div id="drawerPostMeta" class="mono muted" style="font-size:11.5px">
        ${postInfo.author ? `by <span class="author-link" data-author="${esc(postInfo.author)}">${esc(postInfo.author)}</span> ${privPill(postInfo.tier)}` : ""}
        ${postInfo.domain ? ` · ${esc(postInfo.domain)}` : ""}
        ${postInfo.created_ms ? ` · ${fmtTs(postInfo.created_ms)}` : ""}
      </div>
    </div>

    <div class="grid-3" style="margin-bottom:14px">
      <div class="kpi-tile">
        <div class="kpi-label">Peak Score / Cmts</div>
        <div class="kpi-val" id="dpScore">${fmtInt(postInfo.peak_score)} / ${fmtInt(postInfo.peak_comments)}</div>
        <div class="kpi-note" id="dpRatio">${postInfo.eng_ratio != null ? `ratio ${postInfo.eng_ratio}` : ""}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">Sticky TTL / Dur</div>
        <div class="kpi-val" id="dpSticky">${fmtDurMin(postInfo.ttl_min)} / ${fmtDurMin(postInfo.dur_min)}</div>
        <div class="kpi-note" id="dpLift">${postInfo.lift != null ? `${postInfo.lift}x vs day hi-reg` : "—"}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">Monthly Shard</div>
        <div class="kpi-val">${esc(ym)}</div>
        <div class="kpi-note" id="dpShardNote">auto-loading…</div>
      </div>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div class="card-head">
        <div class="card-title">Score &amp; Comment Trajectory</div>
        <div class="card-sub">Amber points = observed stickied</div>
      </div>
      <div id="drawerCurveWrap" class="chart-box-sm">
        ${postInfo.curve && postInfo.curve.length ? '<canvas id="drawerPostCurve"></canvas>' : '<div class="muted mono" style="padding:36px 0;text-align:center;font-size:12px">Loading snapshots from monthly shard…</div>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div>
          <div class="card-title">Thread Evidence (${esc(ym)} SQLite)</div>
          <div class="card-sub">Comment vote-bombs, mod comments, removals &amp; top comments</div>
        </div>
        <span id="drawerPostSqlStatus" class="mono muted" style="font-size:11.5px">loading…</span>
      </div>
      <div id="drawerPostSqlOut"></div>
    </div>
  `;

  if (postInfo.curve && postInfo.curve.length) {
    renderPostCurveChart("drawerPostCurve", postInfo.curve);
  }

  const status = document.getElementById("drawerPostSqlStatus");
  const out = document.getElementById("drawerPostSqlOut");
  const shardNote = document.getElementById("dpShardNote");
  try {
    shardNote.textContent = "querying…";
    const dbh = await openMonthDbRange(ym, (rec, tot) => {
      if (mySeq !== drawerSeq) return;
      const msg = tot
        ? `downloading ${Math.round((100 * rec) / tot)}%…`
        : `downloading ${fmtMb(rec)}…`;
      status.textContent = msg;
      shardNote.textContent = msg;
    });
    if (mySeq !== drawerSeq) return;
    const bytesBefore = await dbh.getBytesRead();

    const pRows = await dbh.query("SELECT * FROM posts WHERE id = ?", [postInfo.id]);
    if (mySeq !== drawerSeq) return;
    const pRow = pRows[0];
    if (!pRow) {
      const shard = (ctxRef.manifest.shards || []).find((x) => x.month === ym);
      const built = shard?.built_ms ? new Date(shard.built_ms).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "an earlier build";
      const titleEl2 = document.getElementById("drawerPostTitle");
      if (titleEl2.textContent === "Loading thread…") titleEl2.textContent = `Post #${postInfo.id}`;
      document.getElementById("drawerCurveWrap").innerHTML =
        '<div class="muted mono" style="padding:36px 0;text-align:center;font-size:12px">No snapshot history available.</div>';
      shardNote.textContent = "not in shard";
      status.textContent = "not archived yet";
      out.innerHTML = `<div class="callout caveat">This post isn't in the <b>${esc(ym)}</b> thread archive yet. That shard was last built <b>${esc(built)}</b>, and posts made after that are added at the next data build.${extUrl ? " You can still open it on patriots.win (button above)." : ""}</div>`;
      return;
    }
    if (pRow) {
      document.getElementById("drawerPostTitle").textContent = pRow.title || `Post #${pRow.id}`;
      const tier = ctxRef.authorMap.get(pRow.author)?.tier || "regular";
      document.getElementById("drawerPostMeta").innerHTML = `
        by <span class="author-link" data-author="${esc(pRow.author)}">${esc(pRow.author)}</span> ${privPill(tier)}
        ${pRow.domain ? ` · ${esc(pRow.domain)}` : ""}
        ${pRow.link ? ` · <a href="${esc(pRow.link)}" target="_blank" rel="noopener">source link ↗</a>` : ""}
        · ${fmtTs(pRow.created_ms)}
      `;
      if (pRow.uuid) {
        const a = document.getElementById("drawerPostExtLink");
        a.href = postExternalUrl(pRow.uuid);
        a.classList.remove("hidden");
      }
      if (pRow.is_stickied) {
        document.getElementById("drawerPostStickyBadge").innerHTML = '<span class="sig-pill sig-power">sticky</span>';
      }
      document.getElementById("dpScore").textContent = `${fmtInt(pRow.peak_score)} / ${fmtInt(pRow.peak_comments)}`;
      document.getElementById("dpRatio").textContent = `ratio ${(pRow.peak_score / Math.max(1, pRow.peak_comments)).toFixed(1)}`;
      if (pRow.first_sticky_ms) {
        const ttl = (pRow.first_sticky_ms - pRow.created_ms) / 60000;
        const dur = pRow.last_sticky_ms ? (pRow.last_sticky_ms - pRow.first_sticky_ms) / 60000 : 0;
        document.getElementById("dpSticky").textContent = `${fmtDurMin(ttl)} / ${fmtDurMin(dur)}`;
      }
    }

    const snapRows = await dbh.query(
      "SELECT observed_ms, score, comments, is_stickied FROM post_snapshots WHERE post_id = ? ORDER BY observed_ms",
      [postInfo.id]
    );
    if (mySeq !== drawerSeq) return;
    if (snapRows.length && pRow) {
      document.getElementById("drawerCurveWrap").innerHTML = '<canvas id="drawerPostCurve"></canvas>';
      const curve = snapRows.map((s) => [
        Math.round((s.observed_ms - pRow.created_ms) / 60000),
        s.score,
        s.comments,
        s.is_stickied,
      ]);
      renderPostCurveChart("drawerPostCurve", curve);
    } else if (!postInfo.curve?.length) {
      document.getElementById("drawerCurveWrap").innerHTML =
        '<div class="muted mono" style="padding:36px 0;text-align:center;font-size:12px">No time-series snapshots retained for this post (below score/flag threshold).</div>';
    }

    const cmtsRows = await dbh.query(
      `SELECT id, author, score, created_ms, is_removed, removal_source, is_moderator, raw_content
       FROM comments
       WHERE post_id = ?
       ORDER BY is_moderator DESC, is_removed DESC, score DESC LIMIT 45`,
      [postInfo.id]
    );
    if (mySeq !== drawerSeq) return;

    const bytesAfter = await dbh.getBytesRead();
    const deltaBytes = Math.max(0, bytesAfter - bytesBefore);
    shardNote.textContent = dbh.mode === "range" ? `HTTP Range (${fmtBytes(deltaBytes || bytesAfter)})` : "loaded (full)";
    status.textContent = `${snapRows.length} snaps · ${cmtsRows.length} cmts`;
    out.innerHTML = `
      <div class="kpi-label" style="margin:6px 0">Thread Comments (${cmtsRows.length} shown — mods, removals &amp; top-scored)</div>
      ${
        cmtsRows.length
          ? cmtsRows
              .map((c) => {
                const tier = ctxRef.authorMap.get(c.author)?.tier || "regular";
                return `<div class="evidence-item">
                  <div class="evidence-meta">
                    <span class="author-link" data-author="${esc(c.author)}">${esc(c.author)}</span> ${privPill(tier)}
                    ${c.is_removed ? `<span class="sig-pill sig-mod">${esc(c.removal_source || "removed")}</span>` : ""}
                    <span class="mono muted">${fmtTs(c.created_ms)} · score ${c.score}</span>
                  </div>
                  <div class="evidence-text">${esc(c.raw_content || (c.is_removed ? "[body scrubbed by site upon removal]" : "[text trimmed — score < 3]"))}</div>
                </div>`;
              })
              .join("")
          : `<div class="muted" style="font-size:12px">No comments recorded for this post in ${ym}.sqlite.</div>`
      }
    `;
  } catch (err) {
    if (mySeq !== drawerSeq) return;
    shardNote.textContent = "error";
    status.textContent = `Error: ${err.message}`;
  }
}


function cosineSim24(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < 24; i++) {
    const x = a?.[i] || 0;
    const y = b?.[i] || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function dayDiff(d1, d2) {
  if (!d1 || !d2) return null;
  return Math.round((Date.parse(d2 + "T00:00:00Z") - Date.parse(d1 + "T00:00:00Z")) / 86400000);
}

export async function openCompareDrawer(nameA, nameB) {
  const mySeq = ++drawerSeq;
  setDrawerLink(`c:${nameA}:${nameB}`);
  openShell(`<span>Compare:</span> <span style="color:var(--cyan)">${esc(nameA)}</span> <span class="muted">vs</span> <span style="color:var(--amber)">${esc(nameB)}</span>`, true);
  bodyEl().innerHTML = `<div class="boot-loader"><div class="spinner"></div><div class="mono muted">Loading both dossiers…</div></div>`;

  try {
  const [profA, profB] = await Promise.all([
    ctxRef.getAuthorProfile(nameA),
    ctxRef.getAuthorProfile(nameB),
  ]);
  if (mySeq !== drawerSeq) return;
  if (!profA || !profB) {
    bodyEl().innerHTML = `<div class="callout caveat">Both accounts must be profiled to compare side-by-side (${!profA ? esc(nameA) : ""}${!profA && !profB ? ", " : ""}${!profB ? esc(nameB) : ""} not in profiled table).</div>`;
    return;
  }

  const [topA, topB] = await Promise.all([
    loadAuthorTop(profA.b, profA.author).catch(() => null),
    loadAuthorTop(profB.b, profB.author).catch(() => null),
  ]);
  if (mySeq !== drawerSeq) return;

  openShell(`
    <span style="color:var(--cyan)">${esc(profA.author)}</span>
    <span class="muted">vs</span>
    <span style="color:var(--amber)">${esc(profB.author)}</span>
    <button type="button" class="btn btn-sm" id="cmpSwapBtn" title="Swap accounts">⇄ Swap</button>
    <button type="button" class="btn btn-sm" id="cmpOpenA">${esc(profA.author)} →</button>
    <button type="button" class="btn btn-sm" id="cmpOpenB">${esc(profB.author)} →</button>
  `, true);

  const simPct = Math.round(cosineSim24(profA.hours_24, profB.hours_24) * 100);
  // Timeline overlap / handoff analysis
  const overlapStart = profA.first_day > profB.first_day ? profA.first_day : profB.first_day;
  const overlapEnd = profA.last_day < profB.last_day ? profA.last_day : profB.last_day;
  const overlapDays = overlapStart <= overlapEnd ? dayDiff(overlapStart, overlapEnd) + 1 : 0;
  let timelineNote;
  if (overlapDays > 0) {
    timelineNote = `Active windows overlap by <b>${fmtInt(overlapDays)} days</b> (${overlapStart} → ${overlapEnd}).`;
  } else {
    const first = profA.last_day < profB.first_day ? profA : profB;
    const second = first === profA ? profB : profA;
    const gap = dayDiff(first.last_day, second.first_day);
    timelineNote = `<b>Zero overlap:</b> ${esc(second.author)} first appeared <b>${fmtInt(gap)} day${gap === 1 ? "" : "s"}</b> after ${esc(first.author)} went dark (${first.last_day} → ${second.first_day})${gap <= 14 ? " — potential alt handoff window" : ""}.`;
  }

  // Shared footprint: domains, @X handles, campaigns, and threads
  const domKey = (x) => (typeof x === "string" ? x : Array.isArray(x) ? x[0] : x?.d || "");
  const xKey = (x) => (typeof x === "string" ? x : Array.isArray(x) ? x[0] : x?.h || "");
  const domsA = new Set((topA?.top_domains || []).map(domKey).filter(Boolean));
  const sharedDoms = (topB?.top_domains || []).map(domKey).filter((d) => d && domsA.has(d));
  const xA = new Set((topA?.top_x_handles || []).map(xKey).filter(Boolean));
  const sharedX = (topB?.top_x_handles || []).map(xKey).filter((h) => h && xA.has(h));
  const postsOf = (td) => {
    const m = new Map();
    for (const c of [...(td?.top_comments || []), ...(td?.removed_comments || [])]) {
      if (c.post_id) m.set(c.post_id, { id: c.post_id, uuid: c.post_uuid, month: c.month, title: c.post_title || `#${c.post_id}` });
    }
    for (const p of td?.top_posts || []) {
      if (p.id) m.set(p.id, { id: p.id, uuid: p.uuid, month: p.month, title: p.title || `#${p.id}` });
    }
    return m;
  };
  const pMapA = postsOf(topA);
  const pMapB = postsOf(topB);
  const sharedThreads = [];
  for (const [pid, info] of pMapA) {
    if (pMapB.has(pid)) sharedThreads.push(info);
  }
  const sharedCamps = (profA.campaigns || []).filter((c) => (profB.campaigns || []).includes(c));
  const sameChain = profA.chain != null && profA.chain === profB.chain;

  const statRows = [
    ["Status", endStateBadge(profA.end_state, profA.gone_days, profA.gone_hours), endStateBadge(profB.end_state, profB.gone_days, profB.gone_hours)],
    ["Role / Tags", `${privPill(profA.tier)} ${(profA.tags || []).map((t) => privPill(t)).join(" ")}`, `${privPill(profB.tier)} ${(profB.tags || []).map((t) => privPill(t)).join(" ")}`],
    ["Window", `<span class="mono">${profA.first_day} → ${profA.last_day}</span>`, `<span class="mono">${profB.first_day} → ${profB.last_day}</span>`],
    ["Active / Act·d", `${fmtInt(profA.active_days)}d · ${profA.actions_per_day}/d`, `${fmtInt(profB.active_days)}d · ${profB.actions_per_day}/d`],
    ["Posts / Stickies", `${fmtInt(profA.posts)} / ${fmtInt(profA.stickies)} (${profA.sticky_pct}%)`, `${fmtInt(profB.posts)} / ${fmtInt(profB.stickies)} (${profB.sticky_pct}%)`],
    ["Comments / Avg", `${fmtInt(profA.comments)} · ${profA.avg_cmt_score} pts`, `${fmtInt(profB.comments)} · ${profB.avg_cmt_score} pts`],
    ["Removals / Nukes", `${fmtInt(profA.removed)} (${profA.rem_rate}%) · ${fmtInt(profA.nuked)} nuked`, `${fmtInt(profB.removed)} (${profB.rem_rate}%) · ${fmtInt(profB.nuked)} nuked`],
    ["Bot / Shill / Burner", `${profA.bot_score} / ${profA.shill_score} / ${profA.burner_score}`, `${profB.bot_score} / ${profB.shill_score} / ${profB.burner_score}`],
    ["Est. TZ / Age", `${profA.tz ? tzPill(profA.tz) : "—"} ${profA.joined ? agePill(profA.joined) : ""}`, `${profB.tz ? tzPill(profB.tz) : "—"} ${profB.joined ? agePill(profB.joined) : ""}`],
    ["Clock Entropy / Gap", `${profA.entropy} · ${profA.sleep_gap}h gap`, `${profB.entropy} · ${profB.sleep_gap}h gap`],
    ["Repeat Text / Fast <60s", `${profA.dup_pct || 0}% · ${fmtInt(profA.fast_cmts || 0)}`, `${profB.dup_pct || 0}% · ${fmtInt(profB.fast_cmts || 0)}`],
  ];

  bodyEl().innerHTML = `
    <div class="grid-3" style="margin-bottom:12px">
      <div class="kpi-tile">
        <div class="kpi-label">24h Clock Similarity</div>
        <div class="kpi-val" style="color:${simPct >= 88 ? "var(--amber)" : simPct >= 75 ? "var(--cyan)" : "var(--ink)"}">${simPct}%</div>
        <div class="kpi-note">cosine similarity of UTC hourly profiles</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">Timeline Relation</div>
        <div class="kpi-val">${overlapDays > 0 ? `${fmtInt(overlapDays)}d overlap` : "No overlap"}</div>
        <div class="kpi-note">${overlapDays > 0 ? `${overlapStart.slice(5)} → ${overlapEnd.slice(5)}` : "disjoint active periods"}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">Shared Footprint</div>
        <div class="kpi-val">${sharedX.length + sharedDoms.length + sharedThreads.length}</div>
        <div class="kpi-note">${sharedX.length} @X · ${sharedDoms.length} domains · ${sharedThreads.length} sampled threads</div>
      </div>
    </div>

    <div class="callout" style="margin-bottom:12px">${timelineNote}${sameChain ? ` <b>Linked in Ban-Evasion Chain #${profA.chain + 1}.</b>` : ""}${sharedCamps.length ? ` Shared raid campaign(s): #${sharedCamps.map((c) => c + 1).join(", #")}.` : ""}</div>

    <div class="card" style="margin-bottom:12px">
      <div class="card-head">
        <div class="card-title">Overlaid 24-Hour UTC Activity Clocks (% of activity per hour)</div>
        <div class="card-sub mono">similarity ${simPct}%</div>
      </div>
      <div class="chart-box-sm"><canvas id="drawerCompareClock"></canvas></div>
    </div>

    <div class="card" style="margin-bottom:12px;padding:12px 14px">
      <div class="card-title" style="margin-bottom:8px">Aligned Weekly Activity Strips</div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="mono" style="width:140px;color:var(--cyan);overflow:hidden;text-overflow:ellipsis">${esc(profA.author)}</span>
          ${weekStripHtml(profA.weekly, ctxRef.manifest.weeks)}
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="mono" style="width:140px;color:var(--amber);overflow:hidden;text-overflow:ellipsis">${esc(profB.author)}</span>
          ${weekStripHtml(profB.weekly, ctxRef.manifest.weeks)}
        </div>
      </div>
    </div>

    <div class="card" style="margin-bottom:12px">
      <div class="card-title" style="margin-bottom:8px">Head-to-Head Metrics</div>
      <div class="table-wrap"><table class="data cmp-stat-tbl">
        <thead><tr><th>Metric</th><th style="color:var(--cyan)">${esc(profA.author)}</th><th style="color:var(--amber)">${esc(profB.author)}</th></tr></thead>
        <tbody>${statRows.map(([k, va, vb]) => `<tr><td class="muted">${k}</td><td>${va}</td><td>${vb}</td></tr>`).join("")}</tbody>
      </table></div>
    </div>

    <div class="card">
      <div class="card-title" style="margin-bottom:8px">Shared Sources &amp; Sampled Threads</div>
      <div class="cmp-grid" style="margin-bottom:8px">
        <div class="cmp-col cmp-col-a">
          <div class="kpi-label" style="margin-bottom:4px">Shared @X Handles (${sharedX.length})</div>
          <div style="font-size:12px">${sharedX.length ? sharedX.map((h) => xHandleHtml(h)).join(" · ") : '<span class="muted">None in top handles</span>'}</div>
        </div>
        <div class="cmp-col cmp-col-b">
          <div class="kpi-label" style="margin-bottom:4px">Shared Domains (${sharedDoms.length})</div>
          <div class="mono" style="font-size:11.5px">${sharedDoms.length ? sharedDoms.map((d) => esc(d)).join(" · ") : '<span class="muted">None in top domains</span>'}</div>
        </div>
      </div>
      ${
        sharedThreads.length
          ? `<div class="kpi-label" style="margin:6px 0 4px">Overlapping Sampled Threads (${sharedThreads.length})</div>
             <div style="display:flex;flex-direction:column;gap:4px">
               ${sharedThreads.slice(0, 12).map((t) => `<div style="font-size:12px"><span class="post-link" data-post-id="${t.id}" data-post-uuid="${esc(t.uuid || "")}" data-post-month="${esc(t.month || "")}">${esc(t.title)}</span></div>`).join("")}
             </div>`
          : `<div class="muted" style="font-size:12px">No shared threads found in their top/removed comment samples.</div>`
      }
    </div>
  `;

  renderCompareCircadianChart("drawerCompareClock", profA.author, profA.hours_24, profB.author, profB.hours_24);

  document.getElementById("cmpSwapBtn")?.addEventListener("click", () => openCompareDrawer(profB.author, profA.author));
  document.getElementById("cmpOpenA")?.addEventListener("click", () => openAuthorDrawer(profA.author));
  document.getElementById("cmpOpenB")?.addEventListener("click", () => openAuthorDrawer(profB.author));
  } catch (err) {
    if (mySeq !== drawerSeq) return;
    console.error("openCompareDrawer failed", err);
    bodyEl().innerHTML = `<div class="callout caveat">Couldn't load side-by-side comparison: ${esc(err?.message || String(err))}</div>`;
  }
}
