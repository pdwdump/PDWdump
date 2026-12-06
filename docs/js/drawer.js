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
import { destroyChart, renderCircadianChart, renderPostCurveChart } from "./charts.js";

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
  destroyChart("drawerPostCurve");
  backdrop().classList.add("hidden");
  drawer().classList.add("hidden");
  if (drawerLink) setDrawerLink(null);
}

function openShell(titleHtml) {
  titleEl().innerHTML = titleHtml;
  backdrop().classList.remove("hidden");
  drawer().classList.remove("hidden");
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
    <span>${esc(prof.author)}</span>
    ${privPill(prof.tier)}
    ${(prof.tags || []).map((t) => privPill(t)).join(" ")}
    ${endStateBadge(prof.end_state, prof.gone_days)}
    ${prof.joined ? agePill(prof.joined) : ""}
    ${prof.tz ? tzPill(prof.tz) : ""}
    <a class="btn btn-sm" href="https://patriots.win/u/${encodeURIComponent(prof.author)}" target="_blank" rel="noopener">patriots.win ↗</a>
  `);

  const scoreCards = [
    { label: "Bot / Cadence", val: prof.bot_score, cls: "sig-bot", reasons: prof.bot_reasons },
    { label: "Removals / Ban", val: prof.rem_score, cls: "sig-mod", reasons: prof.rem_reasons },
    { label: "Shill / Source", val: prof.shill_score, cls: "sig-shill", reasons: prof.shill_reasons },
    { label: "Burner / Churn", val: prof.burner_score, cls: "sig-vote", reasons: prof.burner_reasons },
    { label: "Editorial / VIP", val: prof.power_score, cls: "sig-power", reasons: prof.power_reasons },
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
    ...scoreCards.flatMap((s) => (s.reasons || []).map((r) => ({ tag: s.label.split(" ")[0], cls: s.cls, text: r }))),
  ];

  bodyEl().innerHTML = `
    <div class="grid-3" style="margin-bottom:12px;gap:8px">
      ${scoreCards
        .map(
          (s) => `
        <div class="kpi-tile">
          <div class="kpi-label">${s.label}</div>
          <div class="kpi-val"><span class="sig-pill ${s.val >= 35 ? s.cls : ""}" style="font-size:15px">${s.val}</span><span class="muted" style="font-size:11px">/100</span></div>
        </div>`
        )
        .join("")}
    </div>

    ${
      allReasons.length
        ? `<div class="card" style="margin-bottom:12px;padding:11px 14px">
            <div class="kpi-label" style="margin-bottom:4px">Forensic Indicators</div>
            <div class="reason-list">
              ${allReasons
                .map((r) => `<span class="reason-chip"><span class="sig-pill ${r.cls}" style="margin-right:4px">${esc(r.tag)}</span>${esc(r.text)}</span>`)
                .join("")}
            </div>
          </div>`
        : ""
    }

    <div class="grid-3" style="margin-bottom:12px">
      <div class="kpi-tile">
        <div class="kpi-label">Posts / Stickies</div>
        <div class="kpi-val">${fmtInt(prof.posts)} / <span style="color:var(--amber)">${fmtInt(prof.stickies)}</span></div>
        <div class="kpi-note">${prof.sticky_pct}% sticky${prof.lift ? ` · ${prof.lift}x lift` : ""}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">Comments / Karma</div>
        <div class="kpi-val">${fmtInt(prof.comments)}</div>
        <div class="kpi-note">${prof.cmts_per_day}/day · avg ${prof.avg_cmt_score} pts</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">Removals / Nukes</div>
        <div class="kpi-val" style="color:${prof.rem_rate >= 10 ? "var(--rose)" : "var(--ink)"}">${fmtInt(prof.removed)} <span class="muted" style="font-size:12px">(${prof.rem_rate}%)</span></div>
        <div class="kpi-note">${fmtInt(prof.nuked)} nuked · ${fmtInt(prof.filter_rem || 0)} filtered</div>
      </div>
    </div>

    <div class="card" style="margin-bottom:12px;padding:12px 14px">
      <div class="card-head" style="margin-bottom:6px">
        <div class="card-title">Lifespan &amp; Weekly Activity (${prof.first_day} → ${prof.last_day})</div>
        <div class="mono muted" style="font-size:11px">${prof.lifespan_days}d span · ${fmtInt(prof.active_days)} active days · ${prof.actions_per_day}/day</div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div>${weekStripHtml(prof.weekly, ctxRef.manifest.weeks)}</div>
        <div class="mono muted" style="font-size:11px">${prof.fast_cmts ? `${prof.fast_cmts} comments <60s after posting · ` : ""}${prof.dup_pct ? `${prof.dup_pct}% repeat text` : ""}</div>
      </div>
    </div>

    <div class="card" style="margin-bottom:12px">
      <div class="card-head">
        <div class="card-title">24-Hour UTC Activity Clock</div>
        <div class="card-sub mono">entropy ${prof.entropy} · gap ${prof.sleep_gap}h · 10h peak ${prof.shift_pct || 0}%${prof.avg_cmt_len ? ` · avg ${prof.avg_cmt_len} chars` : ""}</div>
      </div>
      <div class="chart-box-sm"><canvas id="drawerCircadian"></canvas></div>
    </div>

    <!-- Auto-loaded Pre-Sharded Top Comments, Removed Comments & Top Posts (~45 KB gz bucket, zero 50MB SQLite downloads!) -->
    <div class="card" style="margin-bottom:12px" id="drawerAuthorTopCard">
      <div class="mono muted" style="font-size:12px;padding:12px 0;text-align:center">Loading pre-sharded comment &amp; removal history…</div>
    </div>
  `;

  renderCircadianChart("drawerCircadian", prof.hours_24);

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
