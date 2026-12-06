// PDWdump main bootstrap: Ultra-low-bandwidth lazy shard loader, Sidebar Router & Subtabs

import {
  addSessionBytes,
  endStateBadge,
  esc,
  fmtBytes,
  fmtInt,
  loadAuthorByName,
  loadAuthorReasons,
  loadAuthorTable,
  loadCampaigns,
  loadCommentsHub,
  loadCommunity,
  loadCore,
  loadDomains,
  loadDynamics,
  loadModeration,
  loadNarratives,
  loadOps,
  loadPostsHub,
  loadSticky,
  onBandwidthChange,
  privPill,
  resetSessionBytes,
} from "./api.js";
import { destroyAllCharts } from "./charts.js";
import { closeDrawer, getDrawerLink, initDrawer, openAuthorDrawer, openHandleDrawer, openPostDrawer } from "./drawer.js";
import { createOverviewView } from "./views/overview.js";
import { createVitalityView } from "./views/vitality.js";
import { createDailyView } from "./views/daily.js";
import { createNarrativesView } from "./views/narratives.js";
import { createBurnersView } from "./views/burners.js";
import { createBotsView } from "./views/bots.js";
import { createStickyView } from "./views/sticky.js";
import { createCampaignsView } from "./views/campaigns.js";
import { createModerationView } from "./views/moderation.js";
import { createDynamicsView } from "./views/dynamics.js";
import { createCommunityView } from "./views/community.js";
import { createDomainsView } from "./views/domains.js";
import { createAuthorsView } from "./views/authors.js";
import { createCommentsView } from "./views/comments.js";

// Normalize compacted author records (omitted zero/empty fields restored to safe defaults)
function hydrateAuthor(a) {
  return {
    posts: 0,
    comments: 0,
    stickies: 0,
    sticky_pct: 0,
    costicky_max: 0,
    active_days: 1,
    gone_days: 0,
    cmts_per_day: 0,
    actions_per_day: 0,
    karma: 0,
    avg_cmt_score: 0,
    threads: 0,
    entropy: 0,
    active_hrs: 0,
    sleep_gap: 0,
    fast_cmts: 0,
    fast_rate: 0,
    later_wins: 0,
    later_attempts: 0,
    passed_over: 0,
    dup_pct: 0,
    removed: 0,
    nuked: 0,
    filter_rem: 0,
    rem_rate: 0,
    rem_score: 0,
    shill_score: 0,
    shill_target: "",
    mod_sticky_cmts: 0,
    mod_first_cmts: 0,
    bot_score: 0,
    burner_score: 0,
    burner_rank: 0,
    power_score: 0,
    shift_pct: 0,
    tz: "",
    tags: [],
    hours_24: [],
    weekly: [],
    bot_reasons: [],
    rem_reasons: [],
    shill_reasons: [],
    burner_reasons: [],
    power_reasons: [],
    ...a,
  };
}

async function boot() {
  const appEl = document.getElementById("app");
  // Wire session bandwidth counter & reset button immediately
  const bwValEl = document.getElementById("bwVal");
  const bwResetBtn = document.getElementById("bwReset");
  if (bwValEl) {
    onBandwidthChange((bytes) => {
      bwValEl.textContent = fmtBytes(bytes);
    });
  }
  if (bwResetBtn) {
    bwResetBtn.addEventListener("click", () => resetSessionBytes());
  }
  // Seed initial same-origin page shell transfer size (HTML/CSS/JS)
  try {
    const origin = window.location.origin;
    let initBytes = 0;
    const navEntries = performance.getEntriesByType("navigation");
    if (navEntries?.[0]?.transferSize) initBytes += navEntries[0].transferSize;
    for (const r of performance.getEntriesByType("resource")) {
      if (r.name.startsWith(origin) && !r.name.includes("/data/")) {
        initBytes += r.transferSize || r.encodedBodySize || 0;
      }
    }
    if (initBytes > 0) addSessionBytes(initBytes);
  } catch {}

  try {
    // Only fetch tiny core.json on initial load for minimal GitHub Pages bandwidth!
    const core = await loadCore();
    const allDays = core.calendar || [];
    const minDay = allDays[0]?.day || core.date_range.start;
    const maxDay = allDays[allDays.length - 1]?.day || core.date_range.end;

    const ctx = {
      manifest: core,
      authors: [],
      authorMap: new Map(),
      span: {
        preset: "all",
        from: minDay,
        to: maxDay,
        minDay,
        maxDay,
      },
      isFullSpan() {
        return ctx.span.from <= minDay && ctx.span.to >= maxDay;
      },
      inSpan(day) {
        if (!day) return true;
        return day >= ctx.span.from && day <= ctx.span.to;
      },
      weekInSpan(startDay) {
        if (!startDay) return true;
        // Include a week if its 7-day window overlaps [from, to]
        const d = new Date(startDay + "T00:00:00Z");
        d.setUTCDate(d.getUTCDate() + 6);
        const endDay = d.toISOString().slice(0, 10);
        return endDay >= ctx.span.from && startDay <= ctx.span.to;
      },
      authorTable: [],        // All profiled users decoded from binary table.bin (~150 KB gz)
      reasonsMap: {},         // author -> [botReason, shillReason, lifecycleReason] (lazy)
      _loaded: {
        authorTable: false,
        reasons: false,
        ops: false,
        narratives: false,
        domains: false,
        posts_hub: false,
        comments_hub: false,
      },
      async ensureAuthorTable() {
        if (ctx._loaded.authorTable) return ctx.authorTable;
        ctx.authorTable = await loadAuthorTable();
        ctx._loaded.authorTable = true;
        return ctx.authorTable;
      },
      async ensureReasons() {
        if (ctx._loaded.reasons) return ctx.reasonsMap;
        ctx.reasonsMap = (await loadAuthorReasons()) || {};
        ctx._loaded.reasons = true;
        return ctx.reasonsMap;
      },
      async getAuthorProfile(name) {
        if (ctx.authorMap.has(name)) return ctx.authorMap.get(name);
        const raw = await loadAuthorByName(name);
        if (!raw) return null;
        const h = hydrateAuthor(raw);
        ctx.authorMap.set(name, h);
        return h;
      },
      async ensureOps() {
        if (ctx._loaded.ops) return ctx.manifest.radar;
        const ops = await loadOps();
        ctx.manifest.moderators = ops.moderators;
        ctx.manifest.radar = ops;
        ctx._loaded.ops = true;
        return ops;
      },
      async ensureNarratives() {
        if (ctx._loaded.narratives) return ctx.manifest.narratives;
        ctx.manifest.narratives = await loadNarratives();
        ctx._loaded.narratives = true;
        return ctx.manifest.narratives;
      },
      async ensureDomains() {
        if (ctx._loaded.domains) return ctx.manifest.domains;
        ctx.manifest.domains = await loadDomains();
        ctx._loaded.domains = true;
        return ctx.manifest.domains;
      },
      async ensurePostsHub() {
        if (ctx._loaded.posts_hub) return ctx.manifest.posts_hub;
        const raw = await loadPostsHub();
        if (raw && Array.isArray(raw.items)) {
          const resolve = (idxs) => (idxs || []).map((i) => raw.items[i]).filter(Boolean);
          ctx.manifest.posts_hub = {
            top_score: resolve(raw.top_score),
            top_comments: resolve(raw.top_comments),
            failed_stickies: resolve(raw.failed_stickies),
          };
        } else {
          ctx.manifest.posts_hub = raw;
        }
        ctx._loaded.posts_hub = true;
        return ctx.manifest.posts_hub;
      },
      // Insight shards (one JSON each, loaded on first visit to their view)
      insights: {},
      async ensureInsight(key) {
        if (ctx.insights[key]) return ctx.insights[key];
        const loader = { sticky: loadSticky, campaigns: loadCampaigns, moderation: loadModeration, dynamics: loadDynamics, community: loadCommunity }[key];
        ctx.insights[key] = await loader();
        return ctx.insights[key];
      },
      async ensureCommentsHub() {
        if (ctx._loaded.comments_hub) return ctx.manifest.comments_hub;
        ctx.manifest.comments_hub = await loadCommentsHub();
        ctx._loaded.comments_hub = true;
        return ctx.manifest.comments_hub;
      },
    };

    initDrawer(ctx);

    const t = core.totals;
    document.getElementById("dateRangeBadge").textContent =
      `${core.date_range.start} → ${core.date_range.end}`;


    const ec = t.end_counts || {};
    document.getElementById("navMetaDays").textContent = `${t.days}d`;
    document.getElementById("navMetaNarratives").textContent = `${t.narrative_terms || 73}`;
    document.getElementById("navMetaBurners").textContent = fmtInt((ec.banned || 0) + (ec.muzzled || 0));
    document.getElementById("navMetaBots").textContent = fmtInt(t.bots_shills_count || 0);
    const H = core.headlines || {};
    document.getElementById("navMetaSticky").textContent = H.sticky_multiplier ? `${H.sticky_multiplier}×` : "";
    document.getElementById("navMetaCampaigns").textContent = fmtInt(H.campaigns?.raid_accounts || 0);
    document.getElementById("navMetaModeration").textContent = fmtInt(t.removals);
    document.getElementById("navMetaDomains").textContent = fmtInt(t.unique_x_handles);
    document.getElementById("navMetaAuthors").textContent = fmtInt(t.authors_profiled);
    document.getElementById("navMetaComments").textContent = `${(t.comments / 1e6).toFixed(1)}M`;

    let currentView = "overview";
    const views = {};

    function renderSidebarSubtabs() {
      document.querySelectorAll(".side-sub-list").forEach((el) => el.remove());
      const v = views[currentView];
      if (!v || typeof v.getSubtabs !== "function") return;
      const subtabs = v.getSubtabs();
      if (!subtabs || !subtabs.length) return;
      const activeKey = v.getActiveSubtab?.();
      const activeBtn = document.querySelector(`.side-btn[data-view="${currentView}"]`);
      if (!activeBtn) return;

      const list = document.createElement("div");
      list.className = "side-sub-list";
      list.innerHTML = subtabs
        .map(
          (st) => `<button class="side-sub-btn ${st.key === activeKey ? "active" : ""}" data-sub="${esc(st.key)}">${esc(st.label)}</button>`
        )
        .join("");
      list.querySelectorAll(".side-sub-btn").forEach((sb) => {
        sb.addEventListener("click", () => {
          v.setSubtab(sb.dataset.sub);
          renderSidebarSubtabs();
        });
      });
      activeBtn.insertAdjacentElement("afterend", list);
    }

    // Global Date Range Bar (persistent across all views)
    const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const spanBarEl = document.getElementById("globalSpanBar");

    function applySpanPreset(preset) {
      ctx.span.preset = preset;
      if (preset === "all") {
        ctx.span.from = minDay;
        ctx.span.to = maxDay;
      } else if (preset === "30d" || preset === "14d" || preset === "7d") {
        const n = parseInt(preset, 10);
        const slice = allDays.slice(-n);
        ctx.span.from = slice[0]?.day || minDay;
        ctx.span.to = maxDay;
      } else if (/^\d{4}-\d{2}$/.test(preset)) {
        const mDays = allDays.filter((d) => d.day.startsWith(preset));
        ctx.span.from = mDays[0]?.day || minDay;
        ctx.span.to = mDays[mDays.length - 1]?.day || maxDay;
      }
    }

    function renderGlobalSpanBar() {
      if (!spanBarEl) return;
      spanBarEl.classList.remove("hidden");
      const spanDaysCount = allDays.filter((d) => d.day >= ctx.span.from && d.day <= ctx.span.to).length;
      spanBarEl.innerHTML = `
        <div class="span-group">
          <span class="mono muted" style="font-size:11px;text-transform:uppercase;letter-spacing:.06em">Span</span>
          <div class="seg-bar" id="gPresetBar">
            ${[
              ["all", "All"],
              ["30d", "30d"],
              ["14d", "14d"],
              ["7d", "7d"],
            ]
              .map(([k, lbl]) => `<button class="seg-btn ${ctx.span.preset === k ? "active" : ""}" data-preset="${k}">${lbl}</button>`)
              .join("")}
          </div>
          <div class="seg-bar" id="gMonthBar">
            ${core.months
              .map((ym) => {
                const mIdx = Number(ym.slice(5, 7)) - 1;
                return `<button class="seg-btn ${ctx.span.preset === ym ? "active" : ""}" data-preset="${ym}">${MONTH_SHORT[mIdx]}</button>`;
              })
              .join("")}
          </div>
        </div>
        <div class="span-group">
          <input type="date" id="gFrom" class="input" value="${ctx.span.from}" min="${minDay}" max="${maxDay}" />
          <span class="muted">→</span>
          <input type="date" id="gTo" class="input" value="${ctx.span.to}" min="${minDay}" max="${maxDay}" />
          <span class="mono muted" style="font-size:11px">${spanDaysCount}d</span>
        </div>
      `;

      const onSpanChange = () => {
        renderGlobalSpanBar();
        if (views[currentView]) {
          destroyAllCharts();
          views[currentView].render(appEl);
        }
      };

      spanBarEl.querySelectorAll("[data-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          applySpanPreset(btn.dataset.preset);
          onSpanChange();
        });
      });
      spanBarEl.querySelector("#gFrom").addEventListener("change", (e) => {
        if (e.target.value) {
          ctx.span.from = e.target.value;
          if (ctx.span.from > ctx.span.to) ctx.span.to = ctx.span.from;
          ctx.span.preset = "custom";
          onSpanChange();
        }
      });
      spanBarEl.querySelector("#gTo").addEventListener("change", (e) => {
        if (e.target.value) {
          ctx.span.to = e.target.value;
          if (ctx.span.to < ctx.span.from) ctx.span.from = ctx.span.to;
          ctx.span.preset = "custom";
          onSpanChange();
        }
      });
    }

    renderGlobalSpanBar();

    const INSIGHT_VIEWS = {
      sticky: ["sticky"],
      campaigns: ["campaigns"],
      moderation: ["moderation"],
      dynamics: ["dynamics"],
      community: ["community"],
    };
    // Lazy-load ONLY the tiny shards required by the target view
    async function ensureViewDeps(name) {
      if (name === "authors") await Promise.all([ctx.ensureAuthorTable(), ctx.ensureOps()]);
      else if (name === "bots") await Promise.all([ctx.ensureAuthorTable(), ctx.ensureReasons()]);
      else if (name === "burners") await Promise.all([ctx.ensureAuthorTable(), ctx.ensureReasons()]);
      else if (INSIGHT_VIEWS[name]) await Promise.all(INSIGHT_VIEWS[name].map((k) => ctx.ensureInsight(k)));
      else if (name === "narratives") await ctx.ensureNarratives();
      else if (name === "domains") await ctx.ensureDomains();
      else if (name === "daily") await Promise.all([ctx.ensurePostsHub(), ctx.ensureOps()]);
      else if (name === "comments") await Promise.all([ctx.ensureAuthorTable(), ctx.ensureOps(), ctx.ensureCommentsHub()]);
    }

    let switchSeq = 0;
    async function switchView(name) {
      if (!views[name]) name = "overview";
      const mySeq = ++switchSeq;
      currentView = name;
      destroyAllCharts();
      document.querySelectorAll(".side-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.view === name);
      });
      // Timespan Explorer has its own dedicated span selector; hide global bar there to avoid confusion
      if (spanBarEl) spanBarEl.classList.toggle("hidden", name === "daily");

      const needsFetch =
        (name === "authors" && (!ctx._loaded.authorTable || !ctx._loaded.ops)) ||
        (name === "bots" && (!ctx._loaded.authorTable || !ctx._loaded.reasons)) ||
        (name === "burners" && (!ctx._loaded.authorTable || !ctx._loaded.reasons)) ||
        (INSIGHT_VIEWS[name] && INSIGHT_VIEWS[name].some((k) => !ctx.insights[k])) ||
        (name === "narratives" && !ctx._loaded.narratives) ||
        (name === "domains" && !ctx._loaded.domains) ||
        (name === "daily" && (!ctx._loaded.posts_hub || !ctx._loaded.ops)) ||
        (name === "comments" && (!ctx._loaded.authorTable || !ctx._loaded.ops || !ctx._loaded.comments_hub));

      if (needsFetch) {
        appEl.innerHTML = `<div class="boot-loader"><div class="spinner"></div><div class="mono muted">Loading view shard…</div></div>`;
      }
      try {
        await ensureViewDeps(name);
      } catch (err) {
        if (mySeq !== switchSeq) return;
        console.error(`Failed to load data for view "${name}"`, err);
        appEl.innerHTML = `<div class="boot-loader"><div class="mono" style="color:var(--rose)">Couldn't load this view's data.</div><div class="mono muted" style="font-size:12px;max-width:560px;text-align:center">${esc(err?.message || String(err))}</div><button class="btn btn-sm" id="retryView">Retry</button></div>`;
        appEl.querySelector("#retryView")?.addEventListener("click", () => switchView(name));
        return;
      }
      if (mySeq !== switchSeq) return;

      views[name].render(appEl);
      renderSidebarSubtabs();
      if (!applyingUrl) window.scrollTo({ top: 0, behavior: "instant" });
      syncUrl();
    }

    // ---- URLs: #/view/subtab?span=..&<view state>&open=<drawer> ----
    // Every view, subtab, time span, view state (selected term, window, sort...) and open drawer is
    // reflected in the address bar, so any screen can be linked to and Back/Forward work.
    let applyingUrl = false;
    let lastPushKey = "";
    function buildUrl() {
      const v = views[currentView];
      const sub = v?.getActiveSubtab?.();
      let path = `#/${currentView}${sub != null && sub !== "" ? "/" + encodeURIComponent(sub) : ""}`;
      const q = new URLSearchParams();
      if (ctx.span.preset === "custom") {
        q.set("from", ctx.span.from);
        q.set("to", ctx.span.to);
      } else if (ctx.span.preset && ctx.span.preset !== "all") q.set("span", ctx.span.preset);
      for (const [k, val] of Object.entries(v?.getUrlState?.() || {})) q.set(k, val);
      const open = getDrawerLink();
      if (open) q.set("open", open);
      const qs = q.toString();
      return { url: path + (qs ? "?" + qs : ""), pushKey: `${path}|${open || ""}` };
    }
    function syncUrl() {
      if (applyingUrl) return;
      const { url, pushKey } = buildUrl();
      if (url === location.hash) return;
      // New history entries for a different screen or drawer; in-place updates for tweaks (sort, term...)
      if (pushKey !== lastPushKey && location.hash) history.pushState(null, "", url);
      else history.replaceState(null, "", url);
      lastPushKey = pushKey;
    }
    let syncTimer = 0;
    const syncSoon = () => {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(syncUrl, 120);
    };
    new MutationObserver(syncSoon).observe(appEl, { childList: true, subtree: true });
    window.addEventListener("pdw:state", syncSoon);

    async function applyUrl() {
      const m = location.hash.match(/^#\/([^/?]+)(?:\/([^?]*))?(?:\?(.*))?$/);
      if (!m || !views[m[1]]) return false;
      const [, view, sub, qs] = m;
      const q = Object.fromEntries(new URLSearchParams(qs || ""));
      applyingUrl = true;
      try {
        if (q.from && q.to) {
          ctx.span.preset = "custom";
          ctx.span.from = q.from < minDay ? minDay : q.from;
          ctx.span.to = q.to > maxDay ? maxDay : q.to;
        } else applySpanPreset(q.span || "all");
        renderGlobalSpanBar();
        const v = views[view];
        if (sub && v.setSubtab) v.setSubtab(decodeURIComponent(sub));
        if (v.setUrlState) v.setUrlState(q);
        await switchView(view);
        if (q.open) {
          const [kind, ...rest] = q.open.split(":");
          if (kind === "u") openAuthorDrawer(rest.join(":"));
          else if (kind === "x") openHandleDrawer(rest.join(":"));
          else if (kind === "p") openPostDrawer({ id: Number(rest[0]), month: rest[1], uuid: rest.slice(2).join(":") });
        } else closeDrawer();
      } finally {
        applyingUrl = false;
      }
      lastPushKey = buildUrl().pushKey;
      return true;
    }
    window.addEventListener("popstate", () => applyUrl());
    // In-page links (href="#/view/sub?…") navigate through the router too
    window.addEventListener("hashchange", () => {
      if (!applyingUrl && buildUrl().url !== location.hash) applyUrl();
    });

    const nav = {
      // go("sticky") or go("sticky", "ledger") / go("sticky:ledger") to land on a specific subtab
      go(viewName, subKey) {
        if (!subKey && viewName.includes(":")) [viewName, subKey] = viewName.split(":");
        if (subKey && views[viewName]?.setSubtab) views[viewName].setSubtab(subKey);
        switchView(viewName);
      },
      openDay(day) {
        views.daily.selectDay(day);
        switchView("daily");
      },
      openUsersSubtab(subKey) {
        views.authors.setSubtab(subKey);
        switchView("authors");
      },
      syncSubtabs() {
        renderSidebarSubtabs();
      },
    };

    views.overview = createOverviewView(ctx, nav);
    views.vitality = createVitalityView(ctx, nav);
    views.daily = createDailyView(ctx, nav);
    views.narratives = createNarrativesView(ctx, nav);
    views.burners = createBurnersView(ctx, nav);
    views.bots = createBotsView(ctx, nav);
    views.sticky = createStickyView(ctx, nav);
    views.campaigns = createCampaignsView(ctx, nav);
    views.moderation = createModerationView(ctx, nav);
    views.dynamics = createDynamicsView(ctx, nav);
    views.community = createCommunityView(ctx, nav);
    views.domains = createDomainsView(ctx, nav);
    views.authors = createAuthorsView(ctx, nav);
    views.comments = createCommentsView(ctx, nav);

    document.querySelectorAll(".side-btn").forEach((b) => {
      b.addEventListener("click", () => switchView(b.dataset.view));
    });
    document.querySelectorAll(".legend-item[data-tax-tab]").forEach((item) => {
      item.addEventListener("click", () => nav.openUsersSubtab(item.dataset.taxTab));
    });
    document.getElementById("brandHome").addEventListener("click", () => switchView("overview"));

    const tagBox = document.getElementById("toggleTags");
    const savedTags = localStorage.getItem("pdw3_tags");
    if (savedTags === "0") {
      tagBox.checked = false;
      document.body.classList.add("hide-tags");
    }
    tagBox.addEventListener("change", () => {
      document.body.classList.toggle("hide-tags", !tagBox.checked);
      localStorage.setItem("pdw3_tags", tagBox.checked ? "1" : "0");
    });

    // Global click delegation for users & posts
    document.body.addEventListener("click", (e) => {
      const aEl = e.target.closest(".author-link[data-author]");
      if (aEl) {
        e.stopPropagation();
        openAuthorDrawer(aEl.dataset.author);
        return;
      }
      const goEl = e.target.closest("[data-go]");
      if (goEl) {
        e.stopPropagation();
        nav.go(goEl.dataset.go);
        return;
      }
      const xEl = e.target.closest(".xh-link[data-handle]");
      if (xEl) {
        e.stopPropagation();
        openHandleDrawer(xEl.dataset.handle);
        return;
      }
      const pEl = e.target.closest("[data-post-id]");
      if (pEl) {
        if (e.target.closest(".author-link") || e.target.closest("a[href]")) return;
        const pid = Number(pEl.dataset.postId);
        const pm = pEl.dataset.postMonth;
        const uuid = pEl.dataset.postUuid || "";
        if (pid) openPostDrawer({ id: pid, uuid, month: pm });
      }
    });

    // Quick user search ('/' shortcut) — uses binary table.bin (~150 KB gz for all profiled users)
    const qsInput = document.getElementById("quickSearch");
    const qsRes = document.getElementById("quickSearchResults");

    qsInput.addEventListener("input", async () => {
      const q = qsInput.value.trim().toLowerCase();
      if (!q) {
        qsRes.classList.add("hidden");
        return;
      }
      if (!ctx._loaded.authorTable) {
        qsRes.innerHTML = `<div class="qs-item muted">Loading user table…</div>`;
        qsRes.classList.remove("hidden");
        await ctx.ensureAuthorTable();
      }
      const matches = [];
      for (let i = 0; i < ctx.authorTable.length && matches.length < 14; i++) {
        if (ctx.authorTable[i].author.toLowerCase().includes(q)) matches.push(ctx.authorTable[i]);
      }
      if (!matches.length) {
        qsRes.innerHTML = `<div class="qs-item muted">No profiled user matching "${esc(q)}"</div>`;
      } else {
        qsRes.innerHTML = matches
          .map(
            (a) => `<div class="qs-item" data-qs-author="${esc(a.author)}">
              <span><b>${esc(a.author)}</b> ${privPill(a.tier)}</span>
              <span>${endStateBadge(a.end_state, a.gone_days)}</span>
            </div>`
          )
          .join("");
      }
      qsRes.classList.remove("hidden");
    });

    qsRes.addEventListener("click", (e) => {
      const item = e.target.closest("[data-qs-author]");
      if (!item) return;
      openAuthorDrawer(item.dataset.qsAuthor);
      qsRes.classList.add("hidden");
      qsInput.value = "";
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".quick-search-wrap")) qsRes.classList.add("hidden");
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "/" && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") {
        e.preventDefault();
        qsInput.focus();
      }
    });

    if (!(await applyUrl())) switchView(currentView);
  } catch (err) {
    appEl.innerHTML = `
      <div class="card">
        <div class="card-title" style="color:var(--rose)">Failed to load PDWdump data</div>
        <p class="muted mono" style="margin-top:8px">${esc(err.message)}</p>
        <p class="muted">Run <code>python3 build.py</code> to generate <code>docs/data/</code>, and serve <code>docs/</code> over HTTP (e.g. <code>python3 -m http.server -d docs 8090</code>).</p>
      </div>
    `;
  }
}

boot();
