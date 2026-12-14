// Data layer: cached JSON shard loader + session bandwidth tracker + infinite scroll + lazy sql.js WASM loader

const jsonCache = new Map();
const sqlDbCache = new Map();
const sqlRangeCache = new Map();
let sqlJsPromise = null;
let httpVfsModPromise = null;
let authorTablePromise = null;

// Session bandwidth tracker (wire bytes via PerformanceResourceTiming / Content-Length fallback)
let sessionBytes = 0;
const bwListeners = new Set();

function notifyBw() {
  for (const fn of bwListeners) {
    try { fn(sessionBytes); } catch {}
  }
}

export function addSessionBytes(n) {
  if (!n || n <= 0) return;
  sessionBytes += n;
  notifyBw();
}

export function getSessionBytes() {
  return sessionBytes;
}

export function resetSessionBytes() {
  sessionBytes = 0;
  notifyBw();
}

export function onBandwidthChange(fn) {
  bwListeners.add(fn);
  fn(sessionBytes);
  return () => bwListeners.delete(fn);
}

export function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function measureTransferBytes(url, res, fallbackBytes) {
  try {
    const abs = new URL(url, window.location.href).href;
    const entries = performance.getEntriesByName(abs);
    if (entries && entries.length) {
      const last = entries[entries.length - 1];
      if (last.transferSize && last.transferSize > 0) return last.transferSize;
      if (last.encodedBodySize && last.encodedBodySize > 0) return last.encodedBodySize;
    }
  } catch {}
  const cl = Number(res?.headers?.get("content-length") || 0);
  if (cl > 0) return cl;
  return fallbackBytes || 0;
}

export async function fetchJSON(path) {
  if (jsonCache.has(path)) return jsonCache.get(path);
  // "no-cache" = revalidate with the server (cheap 304 when unchanged) so a rebuild is never masked by a stale copy
  const p = fetch(path, { cache: "no-cache" }).then(async (res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${path}`);
    const text = await res.text();
    addSessionBytes(measureTransferBytes(path, res, text.length));
    return JSON.parse(text);
  });
  p.catch(() => jsonCache.delete(path));
  jsonCache.set(path, p);
  return p;
}

export function loadCore() {
  return fetchJSON("data/core.json");
}

export function authorHashBucket(name) {
  let h = 5381;
  for (let i = 0; i < name.length; i++) {
    h = ((h * 33) + name.charCodeAt(i)) >>> 0;
  }
  return (h & 0x1ff).toString(16).padStart(3, "0"); // 512 buckets; must match metrics.author_bucket_id
}

const TAG_BITS = [
  [1, "modpet"],
  [4, "bot"],
  [8, "shill"],
  [16, "troll"],
  [64, "burner"],
  [128, "campaign"],
  [256, "chain"],
];
const END_STATES = ["active", "banned", "muzzled", "silent"];

export function decodeAuthorTableBin(buf) {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  const magicVer = bytes[3];
  if (bytes[0] !== 80 || bytes[1] !== 68 || bytes[2] !== 87 || (magicVer !== 51 && magicVer !== 52)) {
    throw new Error("Invalid table.bin magic (expected PDW3/PDW4)");
  }
  const hasGoneHours = magicVer >= 52;
  const n = dv.getUint32(4, true);
  const w = dv.getUint16(8, true);
  const metaLen = dv.getUint32(10, true);
  let off = 14;

  const meta = JSON.parse(new TextDecoder("utf-8").decode(bytes.subarray(off, off + metaLen)));
  off += metaLen;

  const readU8 = () => {
    const out = new Uint8Array(n);
    out.set(bytes.subarray(off, off + n));
    off += n;
    return out;
  };
  const readU16 = () => {
    const out = new Uint16Array(n);
    for (let i = 0; i < n; i++) { out[i] = dv.getUint16(off, true); off += 2; }
    return out;
  };
  const readI16 = () => {
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) { out[i] = dv.getInt16(off, true); off += 2; }
    return out;
  };
  const readU32 = () => {
    const out = new Uint32Array(n);
    for (let i = 0; i < n; i++) { out[i] = dv.getUint32(off, true); off += 4; }
    return out;
  };
  const readI32 = () => {
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) { out[i] = dv.getInt32(off, true); off += 4; }
    return out;
  };

  const tierIdx = readU8();
  const tagMask = readU16();
  const endCode = readU8();
  const goneDays = readU16();
  const goneHours = hasGoneHours ? readU16() : null;
  const firstDayIdx = readU16();
  const lastDayIdx = readU16();
  const posts = readU32();
  const stickies = readU16();
  const comments = readU32();
  const cmtsPerDayX10 = readU16();
  const actPerDayX10 = readU16();
  const activeDays = readU16();
  const karma = readI32();
  const avgCmtScoreX10 = readI16();
  const threads = readU16();
  const removed = readU16();
  const nuked = readU16();
  const filterRem = readU16();
  const remRateX10 = readU16();
  const entropyX1000 = readU16();
  const sleepGap = readU8();
  const dupPctX10 = readU16();
  const laterWins = readU16();
  const fastCmts = readU16();
  const fastRateX10 = readU16();
  const botScore = readU8();
  const remScore = readU8();
  const shillScore = readU8();
  const passedOver = readU16();
  const burnerScore = readU8();
  const burnerRankX10 = readU16();
  const joinedIdx = readU16();
  const tzIdx = readU8();
  const shillTargetIdx = readU16();
  const clockCons = readU8();
  const schedMatch = readU8();
  const burstX100 = readU8();
  const batchPosts = readU16();
  const batch1s = readU16();

  const hoursOff = off;
  off += n * 12;
  const weekBytesPerUser = (w + 1) >> 1;
  const weeksOff = off;

  const { days, tiers, tzs, joineds, shill_targets: shillTargets, authors } = meta;
  const out = new Array(n);

  for (let i = 0; i < n; i++) {
    const mask = tagMask[i];
    const tags = [];
    if (mask) {
      for (let b = 0; b < TAG_BITS.length; b++) {
        if (mask & TAG_BITS[b][0]) tags.push(TAG_BITS[b][1]);
      }
    }

    const h24 = new Array(24);
    const hb = hoursOff + i * 12;
    for (let j = 0; j < 12; j++) {
      const byte = bytes[hb + j];
      h24[j * 2] = byte >> 4;
      h24[j * 2 + 1] = byte & 0x0f;
    }

    const wk = new Array(w);
    const wb = weeksOff + i * weekBytesPerUser;
    for (let j = 0; j < w; j += 2) {
      const byte = bytes[wb + (j >> 1)];
      wk[j] = byte >> 4;
      if (j + 1 < w) wk[j + 1] = byte & 0x0f;
    }

    out[i] = {
      author: authors[i],
      tier: tiers[tierIdx[i]] || "regular",
      tags,
      end_state: END_STATES[endCode[i]] || "active",
      gone_days: goneDays[i],
      gone_hours: goneHours ? goneHours[i] : goneDays[i] * 24,
      first_day: days[firstDayIdx[i]] || "",
      last_day: days[lastDayIdx[i]] || "",
      posts: posts[i],
      stickies: stickies[i],
      comments: comments[i],
      cmts_per_day: cmtsPerDayX10[i] / 10,
      actions_per_day: actPerDayX10[i] / 10,
      active_days: activeDays[i],
      karma: karma[i],
      avg_cmt_score: avgCmtScoreX10[i] / 10,
      threads: threads[i],
      removed: removed[i],
      nuked: nuked[i],
      filter_rem: filterRem[i],
      rem_rate: remRateX10[i] / 10,
      entropy: entropyX1000[i] / 1000,
      sleep_gap: sleepGap[i],
      dup_pct: dupPctX10[i] / 10,
      later_wins: laterWins[i],
      fast_cmts: fastCmts[i],
      fast_rate: fastRateX10[i] / 10,
      bot_score: botScore[i],
      rem_score: remScore[i],
      shill_score: shillScore[i],
      passed_over: passedOver[i],
      clock_cons: clockCons[i],
      sched_match: schedMatch[i],
      burst: (burstX100[i] - 100) / 100,
      batch_posts: batchPosts[i],
      batch_1s: batch1s[i],
      burner_score: burnerScore[i],
      burner_rank: burnerRankX10[i] / 10,
      joined: joineds[joinedIdx[i]] || null,
      tz: tzs[tzIdx[i]] || "",
      shill_target: shillTargets[shillTargetIdx[i]] || "",
      hours_24: h24,
      weekly: wk,
    };
  }
  return out;
}

export function loadAuthorTable() {
  if (authorTablePromise) return authorTablePromise;
  const path = "data/authors/table.bin";
  authorTablePromise = fetch(path, { cache: "no-cache" }).then(async (res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${path}`);
    const buf = await res.arrayBuffer();
    addSessionBytes(measureTransferBytes(path, res, buf.byteLength));
    return decodeAuthorTableBin(buf);
  });
  authorTablePromise.catch(() => {
    authorTablePromise = null;
  });
  return authorTablePromise;
}

export function loadAuthorReasons() {
  return fetchJSON("data/authors/reasons.json");
}

export async function loadAuthorByName(name) {
  const bk = authorHashBucket(name);
  const bucket = await fetchJSON(`data/authors/by_hash/${bk}.json`);
  return bucket[name] || null;
}

// @X handle rundown (posts on the site linking to that account), hashed like author buckets
export async function loadXRundown(handle) {
  const h = String(handle || "").replace(/^@/, "").toLowerCase();
  const bucket = await fetchJSON(`data/x/${authorHashBucket(h)}.json`);
  return bucket[h] || null;
}

/** Clickable @handle that opens the in-app rundown (never links out to x.com). */
export function xHandleHtml(handle, suffix = "") {
  const h = String(handle || "").replace(/^@/, "");
  return `<span class="xh-link" data-handle="${esc(h)}" title="Rundown of posts linking @${esc(h)}">@${esc(h)}${suffix}</span>`;
}

export function loadNarratives() {
  return fetchJSON("data/narratives.json");
}

export function loadDomains() {
  return fetchJSON("data/domains.json");
}

export function loadPostsHub() {
  return fetchJSON("data/posts_hub.json");
}

export function loadPostTitles() {
  return fetchJSON("data/post_titles.json");
}

export function loadCommentsHub() {
  return fetchJSON("data/comments_hub.json");
}

export function loadSticky() {
  return fetchJSON("data/sticky.json");
}

export function loadCampaigns() {
  return fetchJSON("data/campaigns.json");
}

export function loadModeration() {
  return fetchJSON("data/moderation.json");
}

export function loadDynamics() {
  return fetchJSON("data/dynamics.json");
}

export function loadCommunity() {
  return fetchJSON("data/community.json");
}

export function loadOps() {
  return fetchJSON("data/ops.json");
}

export function loadMonth(ym) {
  return fetchJSON(`data/months/${ym}.json`);
}

export function loadDay(day) {
  return fetchJSON(`data/days/${day}.json`);
}

export async function loadAuthorTop(bucketId, authorName) {
  if (!bucketId) return null;
  const bucket = await fetchJSON(`data/author_top/${bucketId}.json`);
  return bucket[authorName] || null;
}

async function initSqlJsEngine() {
  if (!sqlJsPromise) {
    if (typeof window.initSqlJs !== "function") {
      throw new Error("sql.js WASM runtime not loaded yet.");
    }
    sqlJsPromise = window.initSqlJs({
      locateFile: (file) =>
        `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/${file}`,
    });
  }
  return sqlJsPromise;
}

// Monthly SQLite shard URL (".sqlite.png" so GitHub Pages serves it uncompressed; see forensics/shards.py)
export function shardUrl(ym) {
  return `data/db/${ym}.sqlite.png`;
}

export async function loadMonthDb(ym, onProgress) {
  if (sqlDbCache.has(ym)) return sqlDbCache.get(ym);
  const p = (async () => {
    const SQL = await initSqlJsEngine();
    const url = shardUrl(ym);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);

    let buf;
    if (res.body && onProgress) {
      const total = Number(res.headers.get("content-length") || 0);
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        onProgress(received, total);
      }
      const merged = new Uint8Array(received);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      buf = merged;
    } else {
      buf = new Uint8Array(await res.arrayBuffer());
    }
    addSessionBytes(measureTransferBytes(url, res, buf.byteLength));
    return new SQL.Database(buf);
  })();
  sqlDbCache.set(ym, p);
  return p;
}

export async function openMonthDbRange(ym, onProgress) {
  if (sqlRangeCache.has(ym)) return sqlRangeCache.get(ym);
  const p = (async () => {
    const relUrl = shardUrl(ym);
    // Verify real byte ranges: a 206 whose first bytes are the SQLite header. (A server that
    // compresses before ranging, or ignores Range, would otherwise force a full download.)
    let supportsRanges = false;
    try {
      const probe = await fetch(relUrl, { headers: { Range: "bytes=0-99" }, cache: "no-store" });
      const enc = (probe.headers.get("content-encoding") || "").toLowerCase();
      if (probe.status === 206 && (!enc || enc === "identity")) {
        const head = new Uint8Array(await probe.arrayBuffer());
        addSessionBytes(head.byteLength);
        supportsRanges = head.length >= 16 && new TextDecoder().decode(head.subarray(0, 15)) === "SQLite format 3";
      } else {
        probe.body?.cancel();
      }
    } catch {}
    if (!supportsRanges) console.warn(`HTTP Range unavailable for ${relUrl}; downloading the whole shard`);

    if (supportsRanges) {
      try {
        if (!httpVfsModPromise) {
          httpVfsModPromise = import("../vendor/sql.js-httpvfs/index.mjs");
        }
        const mod = await httpVfsModPromise;
        const createDbWorker = (mod.default || mod).createDbWorker;
        const dbUrl = new URL(relUrl, window.location.href).href;
        const workerUrl = new URL("vendor/sql.js-httpvfs/sqlite.worker.js", window.location.href).href;
        const wasmUrl = new URL("vendor/sql.js-httpvfs/sql-wasm.wasm", window.location.href).href;
        const worker = await createDbWorker(
          [{ from: "inline", config: { serverMode: "full", url: dbUrl, requestChunkSize: 4096 } }],
          workerUrl,
          wasmUrl
        );
        let lastBytes = 0;
        const syncBytes = async () => {
          try {
            const total = Number(await worker.worker.bytesRead) || 0;
            if (total > lastBytes) {
              addSessionBytes(total - lastBytes);
              lastBytes = total;
            }
            return total;
          } catch {
            return lastBytes;
          }
        };
        return {
          mode: "range",
          async query(sql, params = []) {
            const rows = await worker.db.query(sql, params);
            await syncBytes();
            return rows;
          },
          getBytesRead: syncBytes,
        };
      } catch (err) {
        console.warn(`HTTP Range SQLite fallback for ${ym}:`, err);
      }
    }

    const db = await loadMonthDb(ym, onProgress);
    return {
      mode: "full",
      async query(sql, params = []) {
        return execSql(db, sql, params).rows;
      },
      async getBytesRead() {
        return 0;
      },
    };
  })();
  sqlRangeCache.set(ym, p);
  return p;
}

export function execSql(db, sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    if (params.length) stmt.bind(params);
    const cols = stmt.getColumnNames();
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return { cols, rows };
  } finally {
    stmt.free();
  }
}

// Formatting & shared UI helpers
export function fmtInt(n) {
  if (n === null || n === undefined) return "—";
  return Number(n).toLocaleString("en-US");
}

export function fmtMb(bytes) {
  if (!bytes) return "0 MB";
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

export function fmtTs(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function fmtDurMin(min) {
  if (min === null || min === undefined) return "—";
  if (min < 60) return `${Math.round(min)}m`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function postExternalUrl(uuid) {
  return uuid ? `https://patriots.win/p/${encodeURIComponent(uuid)}/x` : "";
}

export function privPill(tier) {
  if (!tier || tier === "regular") return "";
  const tips = {
    mod: "Authoritative moderator",
    admin: "Flagged admin",
    pro: "Pro tier account",
    modpet: "Sticky favorite: 120+ stickies with multiple held at once, or 15+ stickies on 30%+ of posts",
    bot: "Mechanical signature: same hours every day without human bursts, links posted seconds apart, copy-paste boilerplate, or sub-60s /new commenting",
    shill: "Single-domain, single-@X-handle, or obsessive single-topic promoter",
    troll: "Heavy mod-removal / nuke target, banned provocateur, or catchphrase spammer",
    burner: "Short-lived high-intensity account burst",
    campaign: "Posted a copy-paste raid script shared with other short-lived accounts",
    chain: "Linked in a ban-evasion chain (successor account resumed the same script/vocabulary)",
    power: "Organic high-volume regular contributor",
  };
  return `<span class="pill priv-pill pill-${esc(tier)}" title="${esc(tips[tier] || tier)}">${esc(tier)}</span>`;
}

export function endStateBadge(endState, goneDays = 0, goneHours = null) {
  if (!endState || endState === "active") {
    return `<span class="pill state-active" title="Active within last 10 days">active</span>`;
  }
  const dur = goneHours != null && goneHours < 48 ? (goneHours < 1 ? "<1h" : `${goneHours}h`) : `${goneDays}d`;
  if (endState === "banned") {
    return `<span class="pill state-banned" title="Final comments wiped by mod nuke/removal; dark ${dur}">banned · ${dur}</span>`;
  }
  if (endState === "muzzled") {
    return `<span class="pill state-muzzled" title="Final comments caught by communityFilter / Pending automod; dark ${dur}">muzzled · ${dur}</span>`;
  }
  return `<span class="pill state-silent" title="Cleanly stopped posting/commenting with no nuke/ban signature; dark ${dur}">silent · ${dur}</span>`;
}

export function manyRemovalsBadge(prof) {
  if (!prof || prof.rem_score < 40) return "";
  return `<span class="sig-pill sig-mod priv-pill" title="${prof.removed} removed (${prof.rem_rate}%), ${prof.nuked} nuked">rem ${prof.removed}</span>`;
}

export function agePill(joined) {
  if (!joined) return `<span class="muted">—</span>`;
  const s = String(joined).trim();
  let cls = "age-y6";
  const mDay = /^(\d+)(h|d|w)$/.exec(s);
  const mMon = /^(\d+)(M|mo)$/.exec(s);
  const mYr = /^(\d+)y$/.exec(s);
  if (mDay) {
    cls = "age-d";
  } else if (mMon) {
    const n = parseInt(mMon[1], 10);
    cls = n <= 3 ? "age-m1" : n <= 6 ? "age-m6" : "age-m12";
  } else if (mYr) {
    const y = parseInt(mYr[1], 10);
    if (y <= 1) cls = "age-y1";
    else if (y === 2) cls = "age-y2";
    else if (y === 3) cls = "age-y3";
    else if (y === 4) cls = "age-y4";
    else if (y === 5) cls = "age-y5";
    else cls = "age-y6";
  }
  return `<span class="age-pill ${cls}" title="Scraped account age: ${esc(s)}">${esc(s)}</span>`;
}

export function tzPill(tz) {
  if (!tz) return `<span class="muted">—</span>`;
  if (tz === "24/7") return `<span class="tz-pill tz-247" title="Flat 24/7 activity — no clear sleep trough">24/7</span>`;
  const m = /^GMT([+-]?\d+)$/.exec(tz);
  const off = m ? parseInt(m[1], 10) : null;
  let cls = "tz-asia";
  let reg = "Asia / Pacific";
  if (off !== null && off >= -10 && off <= -3) {
    cls = "tz-americas";
    reg = "Americas";
  } else if (off !== null && off >= -2 && off <= 3) {
    cls = "tz-europe";
    reg = "Europe / Africa";
  }
  return `<span class="tz-pill ${cls}" title="${reg} — estimated from 7h sleep trough midpoint (~04:00 local)">${esc(tz)}</span>`;
}

// Reusable client-side paginated endless scroll (IntersectionObserver) for tables and card lists
export function mountInfiniteList({ targetEl, sentinelEl, statusEl, items, renderItem, pageSize = 40, emptyHtml = "" }) {
  if (!targetEl) return;
  if (targetEl._infObs) {
    targetEl._infObs.disconnect();
    targetEl._infObs = null;
  }
  targetEl.innerHTML = "";
  const total = items.length;
  let rendered = 0;

  const updateStatus = () => {
    if (!statusEl) return;
    if (total === 0) {
      statusEl.textContent = "0 matching items";
    } else if (rendered < total) {
      statusEl.textContent = `Showing ${fmtInt(rendered)} of ${fmtInt(total)} — scroll for more`;
    } else {
      statusEl.textContent = `Showing all ${fmtInt(total)}`;
    }
  };

  if (total === 0) {
    if (emptyHtml) targetEl.innerHTML = emptyHtml;
    if (sentinelEl) sentinelEl.style.display = "none";
    updateStatus();
    return;
  }

  const appendBatch = () => {
    if (rendered >= total) {
      if (sentinelEl) sentinelEl.style.display = "none";
      updateStatus();
      return;
    }
    const end = Math.min(total, rendered + pageSize);
    const html = items.slice(rendered, end).map((item, idx) => renderItem(item, rendered + idx)).join("");
    targetEl.insertAdjacentHTML("beforeend", html);
    rendered = end;
    updateStatus();
    if (rendered >= total) {
      if (sentinelEl) sentinelEl.style.display = "none";
      if (targetEl._infObs) {
        targetEl._infObs.disconnect();
        targetEl._infObs = null;
      }
    }
  };

  appendBatch();

  if (sentinelEl && rendered < total) {
    sentinelEl.style.display = "";
    sentinelEl.onclick = appendBatch;
    if (typeof IntersectionObserver !== "undefined") {
      const obs = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) appendBatch();
        },
        { rootMargin: "260px 0px" }
      );
      obs.observe(sentinelEl);
      targetEl._infObs = obs;
    }
  } else if (sentinelEl) {
    sentinelEl.style.display = "none";
  }
}

export function authorHtml(name, tier, prof = null) {
  const extraPills =
    prof && Array.isArray(prof.tags) && prof.tags.length
      ? prof.tags.map((t) => ` ${privPill(t)}`).join("")
      : "";
  const remBadge = prof && prof.tier !== "troll" && !(prof.tags || []).includes("troll") && prof.rem_score >= 45 ? ` ${manyRemovalsBadge(prof)}` : "";
  return `<span class="author-link" data-author="${esc(name)}">${esc(name)}</span> ${privPill(tier)}${extraPills}${remBadge}`;
}

export function sparklineCurveSvg(curve, scoreBefore, scoreAfter, dtMin) {
  // Fallback 2-point synthetic curve if snapshot history had only the jump pair
  const pts = Array.isArray(curve) && curve.length >= 2 ? curve : [[0, scoreBefore || 1], [dtMin || 30, scoreAfter || 30]];
  const W = 156;
  const H = 42;
  const pad = 3;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(minX + 1, ...xs);
  const minY = Math.min(0, ...ys);
  const maxY = Math.max(minY + 1, ...ys);

  const coords = pts.map(([x, y]) => {
    const px = pad + ((x - minX) / (maxX - minX)) * (W - pad * 2);
    const py = H - pad - ((y - minY) / (maxY - minY)) * (H - pad * 2);
    return [px.toFixed(1), py.toFixed(1)];
  });
  const lineD = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c[0]},${c[1]}`).join(" ");
  const areaD = `${lineD} L${coords[coords.length - 1][0]},${H - pad} L${coords[0][0]},${H - pad} Z`;
  const durH = maxX >= 120 ? `${(maxX / 60).toFixed(1)}h` : `${maxX}m`;

  return `<div class="spike-spark-wrap" title="Comment upvote trajectory over ${durH} (${pts.length} snapshots)">
    <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="display:block;width:100%;height:42px">
      <path d="${areaD}" fill="rgba(167, 139, 250, 0.22)" />
      <path d="${lineD}" fill="none" stroke="#a78bfa" stroke-width="1.8" stroke-linejoin="round" />
      <circle cx="${coords[coords.length - 1][0]}" cy="${coords[coords.length - 1][1]}" r="2.6" fill="#c4b5fd" />
    </svg>
    <div class="spike-spark-lbl"><span>0m: ${ys[0]}</span><span style="color:#c4b5fd">${durH}: ${ys[ys.length - 1]} pts</span></div>
  </div>`;
}

export function clockStripHtml(hours24) {
  if (!hours24 || !hours24.length) return "";
  const max = Math.max(1, ...hours24);
  const bars = hours24
    .map((v, h) => {
      const pct = Math.max(6, Math.round((v / max) * 100));
      return `<span style="height:${pct}%" title="${String(h).padStart(2, "0")}:00 UTC — ${v}"></span>`;
    })
    .join("");
  return `<span class="clock-strip" aria-label="24h UTC activity">${bars}</span>`;
}

export function weekStripHtml(weekly, weekLabels) {
  if (!weekly || !weekly.length) return "";
  const max = Math.max(1, ...weekly);
  const bars = weekly
    .map((v, i) => {
      const lbl = weekLabels?.[i] || `W${i + 1}`;
      if (!v) return `<span class="zero" style="height:2px" title="${lbl}: 0"></span>`;
      const pct = Math.max(12, Math.round((v / max) * 100));
      return `<span style="height:${pct}%" title="${lbl}: ${v} actions"></span>`;
    })
    .join("");
  return `<span class="week-strip" aria-label="Weekly activity">${bars}</span>`;
}
