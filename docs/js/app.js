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
  loadPostTitles,
  loadSticky,
  onBandwidthChange,
  privPill,
  resetSessionBytes,
} from "./api.js";
import { destroyAllCharts } from "./charts.js";
import { closeDrawer, getDrawerLink, initDrawer, openAuthorDrawer, openCompareDrawer, openHandleDrawer, openPostDrawer } from "./drawer.js";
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
        post_titles: false,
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
      async ensurePostTitles() {
        if (ctx._loaded.post_titles) return ctx.manifest.post_titles;
        const raw = await loadPostTitles();
        const months = raw?.months || [];
        ctx.manifest.post_titles = (raw?.rows || []).map((r) => ({
          id: r[0],
          uuid: r[1],
          month: months[r[2]] || "",
          title: r[3] || "",
          lo: (r[3] || "").toLowerCase(),
          peak_score: r[4] || 0,
          peak_comments: r[5] || 0,
          is_stickied: !!r[6],
        }));
        ctx._loaded.post_titles = true;
        return ctx.manifest.post_titles;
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
          closeMobileNav();
        });
      });
      activeBtn.insertAdjacentElement("afterend", list);
    }

    // Mobile Navigation Drawer
    const sidebarEl = document.getElementById("sidebar");
    const sidebarBackdrop = document.getElementById("sidebarBackdrop");
    const mobileNavBtn = document.getElementById("mobileNavBtn");
    const mobileNavClose = document.getElementById("mobileNavClose");
    function setMobileNav(open) {
      if (!sidebarEl) return;
      sidebarEl.classList.toggle("open", open);
      sidebarBackdrop?.classList.toggle("hidden", !open);
      document.body.classList.toggle("mobile-nav-open", open);
      mobileNavBtn?.setAttribute("aria-expanded", open ? "true" : "false");
    }
    const closeMobileNav = () => setMobileNav(false);
    mobileNavBtn?.addEventListener("click", () => setMobileNav(!sidebarEl?.classList.contains("open")));
    mobileNavClose?.addEventListener("click", closeMobileNav);
    sidebarBackdrop?.addEventListener("click", closeMobileNav);
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && sidebarEl?.classList.contains("open")) closeMobileNav();
    });

    // Global Date Range Bar (persistent across all views)
    const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const spanBarEl = document.getElementById("globalSpanBar");
    let spanBarExpanded = false;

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
      const spanSummaryText =
        ctx.span.preset === "all"
          ? `All (${spanDaysCount}d)`
          : ctx.span.preset === "custom"
            ? `${ctx.span.from.slice(5)} → ${ctx.span.to.slice(5)} (${spanDaysCount}d)`
            : `${ctx.span.preset} (${spanDaysCount}d)`;
      spanBarEl.innerHTML = `
        <div class="span-mobile-summary">
          <span class="mono muted" style="font-size:11px">SPAN <b style="color:var(--ink)">${esc(spanSummaryText)}</b></span>
          <button type="button" class="btn btn-sm span-toggle-btn" id="gSpanToggle">${spanBarExpanded ? "Done ▴" : "Filter ▾"}</button>
        </div>
        <div class="span-controls-body ${spanBarExpanded ? "open" : ""}">
          <div class="span-group">
            <span class="mono muted span-lbl-desktop" style="font-size:11px;text-transform:uppercase;letter-spacing:.06em">Span</span>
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
            <div class="seg-bar span-month-bar" id="gMonthBar">
              ${core.months
                .map((ym) => {
                  const mIdx = Number(ym.slice(5, 7)) - 1;
                  return `<button class="seg-btn ${ctx.span.preset === ym ? "active" : ""}" data-preset="${ym}">${MONTH_SHORT[mIdx]}</button>`;
                })
                .join("")}
            </div>
          </div>
          <div class="span-group span-date-group">
            <input type="date" id="gFrom" class="input" value="${ctx.span.from}" min="${minDay}" max="${maxDay}" />
            <span class="muted">→</span>
            <input type="date" id="gTo" class="input" value="${ctx.span.to}" min="${minDay}" max="${maxDay}" />
            <span class="mono muted" style="font-size:11px">${spanDaysCount}d</span>
          </div>
        </div>
      `;

      spanBarEl.querySelector("#gSpanToggle")?.addEventListener("click", () => {
        spanBarExpanded = !spanBarExpanded;
        renderGlobalSpanBar();
      });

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
          else if (kind === "c") {
            const [uA, ...uB] = rest;
            if (uA && uB.length) openCompareDrawer(uA, uB.join(":"));
          } else if (kind === "x") openHandleDrawer(rest.join(":"));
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
      b.addEventListener("click", () => {
        closeMobileNav();
        switchView(b.dataset.view);
      });
    });
    document.querySelectorAll(".legend-item[data-tax-tab]").forEach((item) => {
      item.addEventListener("click", () => {
        closeMobileNav();
        nav.openUsersSubtab(item.dataset.taxTab);
      });
    });
    document.getElementById("brandHome").addEventListener("click", () => {
      closeMobileNav();
      switchView("overview");
    });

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

    // Global click delegation for users, copy links, compare pairs & posts
    document.body.addEventListener("click", (e) => {
      const cpEl = e.target.closest("[data-copy-hash]");
      if (cpEl) {
        e.stopPropagation();
        const hash = cpEl.dataset.copyHash;
        const full = hash === "__CURRENT__"
          ? location.href
          : `${location.origin}${location.pathname}${hash.startsWith("#") ? hash : "#" + hash}`;
        navigator.clipboard?.writeText(full).catch(() => {});
        const orig = cpEl.textContent;
        cpEl.textContent = "Copied!";
        cpEl.classList.add("copied");
        setTimeout(() => {
          cpEl.textContent = orig;
          cpEl.classList.remove("copied");
        }, 1200);
        return;
      }
      const cmpEl = e.target.closest("[data-cmp-pair]");
      if (cmpEl) {
        e.stopPropagation();
        const [a, b] = cmpEl.dataset.cmpPair.split("|");
        if (a && b) openCompareDrawer(a, b);
        return;
      }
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

    // Omni-Search Palette ('/' shortcut) — users, @X handles, domains, topics & views with keyboard navigation
    const qsInput = document.getElementById("quickSearch");
    const qsRes = document.getElementById("quickSearchResults");
    let qsItems = [];
    let qsIdx = -1;
    let qsSeq = 0;

    const VIEW_JUMP_LIST = [
      { label: "Overview", meta: "Key findings & daily chart", go: "overview" },
      { label: "Macro Trends", meta: "Weekly vitality & turnover", go: "vitality" },
      { label: "Timespan Explorer", meta: "Hourly/daily inspector", go: "daily" },
      { label: "Sticky Economy", meta: "Value, timing, repost races, modpets", go: "sticky" },
      { label: "Moderation", meta: "Removals, reply targets, nukes, ban triggers", go: "moderation" },
      { label: "Campaigns & Evasion", meta: "Raid scripts, evasion chains, swarms", go: "campaigns" },
      { label: "User Directory", meta: "All profiled users & moderators", go: "authors" },
      { label: "Bots & Shills", meta: "Clockwork, batch, copy-paste, snipers", go: "bots" },
      { label: "Burners & Walkaways", meta: "Banned, muzzled, silent departures", go: "burners" },
      { label: "Community Health", meta: "Retention cohorts & voice share", go: "community" },
      { label: "Threads & Scores", meta: "Score curves, controversy, flair", go: "dynamics" },
      { label: "Domains & X (@)", meta: "Link sources & @X handles", go: "domains" },
      { label: "Top Comments", meta: "Upvoted, controversial, removed", go: "comments" },
      { label: "Narrative Pulse", meta: "Emerging topics & story timeline", go: "narratives" },
    ];

    function activateQsItem(item) {
      if (!item) return;
      if (item.kind === "user") openAuthorDrawer(item.val);
      else if (item.kind === "x") openHandleDrawer(item.val);
      else if (item.kind === "domain") {
        nav.go("domains");
      } else if (item.kind === "topic") {
        location.hash = `#/narratives/${encodeURIComponent(item.cat || "All")}?selectedTerm=${encodeURIComponent(item.val)}`;
      } else if (item.kind === "post") {
        openPostDrawer(item.val);
      } else if (item.kind === "view") {
        nav.go(item.val);
      }
      qsRes.classList.add("hidden");
      qsInput.value = "";
      qsIdx = -1;
    }

    function syncQsHighlight() {
      const nodes = qsRes.querySelectorAll(".qs-item[data-qi]");
      nodes.forEach((n, i) => {
        n.classList.toggle("active", i === qsIdx);
        if (i === qsIdx) n.scrollIntoView({ block: "nearest" });
      });
    }

    qsInput.addEventListener("input", async () => {
      const mySeq = ++qsSeq;
      const raw = qsInput.value.trim();
      const q = raw.toLowerCase();
      if (!q) {
        qsRes.classList.add("hidden");
        qsItems = [];
        qsIdx = -1;
        return;
      }

      const wantHandle = q.startsWith("@");
      const cleanQ = wantHandle ? q.slice(1) : q;
      const wantDomain = q.includes(".") && !wantHandle;

      const loaders = [];
      if (!ctx._loaded.authorTable && !wantHandle) loaders.push(ctx.ensureAuthorTable());
      if (!ctx._loaded.domains && (wantHandle || wantDomain || q.length >= 3)) loaders.push(ctx.ensureDomains());
      if (!ctx._loaded.narratives && !wantHandle && q.length >= 2) loaders.push(ctx.ensureNarratives());
      if (!ctx._loaded.post_titles && !wantHandle && q.length >= 3) loaders.push(ctx.ensurePostTitles());
      if (loaders.length) {
        qsRes.innerHTML = `<div class="qs-item muted">Searching archive…</div>`;
        qsRes.classList.remove("hidden");
        await Promise.all(loaders).catch(() => {});
        if (mySeq !== qsSeq) return;
      }

      const groups = [];
      const flat = [];

      // 1. Views & subtabs
      if (!wantHandle) {
        const vMatches = VIEW_JUMP_LIST.filter(
          (v) => v.label.toLowerCase().includes(q) || v.meta.toLowerCase().includes(q) || v.go.includes(q)
        ).slice(0, 4);
        if (vMatches.length) {
          const rows = vMatches.map((v) => {
            const idx = flat.length;
            flat.push({ kind: "view", val: v.go });
            return `<div class="qs-item" data-qi="${idx}"><span><span class="qs-kind qs-k-view">view</span> <b>${esc(v.label)}</b></span><span class="muted" style="font-size:11px">${esc(v.meta)}</span></div>`;
          });
          groups.push({ title: "Views", html: rows.join("") });
        }
      }

      // 2. Users (prefix matches first, then substring)
      if (!wantHandle && ctx.authorTable.length) {
        const pref = [];
        const sub = [];
        for (let i = 0; i < ctx.authorTable.length && pref.length + sub.length < 24; i++) {
          const a = ctx.authorTable[i];
          const lo = a.author.toLowerCase();
          if (lo.startsWith(q)) pref.push(a);
          else if (lo.includes(q)) sub.push(a);
        }
        const uMatches = pref.concat(sub).slice(0, 8);
        if (uMatches.length) {
          const rows = uMatches.map((a) => {
            const idx = flat.length;
            flat.push({ kind: "user", val: a.author });
            return `<div class="qs-item" data-qi="${idx}"><span><b>${esc(a.author)}</b> ${privPill(a.tier)}</span><span>${endStateBadge(a.end_state, a.gone_days, a.gone_hours)}</span></div>`;
          });
          groups.push({ title: "Users", html: rows.join("") });
        }
      }

      // 3. @X Handles
      if (ctx._loaded.domains && ctx.manifest.domains?.top_x_handles) {
        const xSrc = ctx.manifest.domains.top_x_handles;
        const xMatches = xSrc
          .filter((x) => !cleanQ || x.handle.toLowerCase().includes(cleanQ))
          .slice(0, wantHandle ? 10 : 4);
        if (xMatches.length) {
          const rows = xMatches.map((x) => {
            const idx = flat.length;
            flat.push({ kind: "x", val: x.handle });
            return `<div class="qs-item" data-qi="${idx}"><span><span class="qs-kind qs-k-x">@X</span> <b class="mono">@${esc(x.handle)}</b></span><span class="mono muted" style="font-size:11px">${fmtInt(x.posts)} posts · ${fmtInt(x.stickies)}★</span></div>`;
          });
          groups.push({ title: "X Handles", html: rows.join("") });
        }
      }

      // 4. Topics & Stories (all 152 narrative terms + headlines/match keywords)
      if (!wantHandle) {
        const termPool = ctx._loaded.narratives && ctx.manifest.narratives?.terms
          ? ctx.manifest.narratives.terms
          : (ctx.manifest.headlines?.emerging?.terms || []);
        const tMatches = termPool
          .filter(
            (t) =>
              (t.term || "").toLowerCase().includes(q) ||
              (t.category || "").toLowerCase().includes(q) ||
              (t.matches || []).some((m) => m.toLowerCase().includes(q)) ||
              (t.headlines || []).some((h) => (h.title || "").toLowerCase().includes(q))
          )
          .slice(0, 6);
        if (tMatches.length) {
          const rows = tMatches.map((t) => {
            const idx = flat.length;
            flat.push({ kind: "topic", val: t.term, cat: t.category || "All" });
            return `<div class="qs-item" data-qi="${idx}"><span><span class="qs-kind qs-k-topic">topic</span> <b>${esc(t.term)}</b></span><span class="muted" style="font-size:11px">${esc(t.category || "")}</span></div>`;
          });
          groups.push({ title: "Narratives & Stories", html: rows.join("") });
        }
      }

      // 5. Viral & Stickied Post Titles (25.9k posts from post_titles.json — supports multi-word AND search)
      if (!wantHandle && ctx._loaded.post_titles && ctx.manifest.post_titles) {
        const toks = q.split(/\s+/).filter(Boolean);
        const pMatches = [];
        let totalHit = 0;
        const list = ctx.manifest.post_titles;
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          let ok = true;
          for (let k = 0; k < toks.length; k++) {
            if (!p.lo.includes(toks[k])) { ok = false; break; }
          }
          if (ok) {
            totalHit++;
            if (pMatches.length < 8) pMatches.push(p);
          }
        }
        if (pMatches.length) {
          const rows = pMatches.map((p) => {
            const idx = flat.length;
            flat.push({ kind: "post", val: p });
            return `<div class="qs-item" data-qi="${idx}">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1" title="${esc(p.title)}">
                <span class="qs-kind ${p.is_stickied ? "qs-k-topic" : "qs-k-dom"}">${p.is_stickied ? "sticky" : "post"}</span>
                ${esc(p.title)}
              </span>
              <span class="mono muted" style="font-size:10.5px;flex:none">${fmtInt(p.peak_score)} pts · ${esc(p.month.slice(2))}</span>
            </div>`;
          });
          groups.push({ title: `Viral & Stickied Posts (${fmtInt(totalHit)} matches)`, html: rows.join("") });
        }
      }

      // 6. Domains
      if (ctx._loaded.domains && ctx.manifest.domains?.top_domains && !wantHandle) {
        const dMatches = ctx.manifest.domains.top_domains
          .filter((d) => d.domain.toLowerCase().includes(q))
          .slice(0, 4);
        if (dMatches.length) {
          const rows = dMatches.map((d) => {
            const idx = flat.length;
            flat.push({ kind: "domain", val: d.domain });
            return `<div class="qs-item" data-qi="${idx}"><span><span class="qs-kind qs-k-dom">web</span> <b class="mono">${esc(d.domain)}</b></span><span class="mono muted" style="font-size:11px">${fmtInt(d.posts)} posts</span></div>`;
          });
          groups.push({ title: "Domains", html: rows.join("") });
        }
      }

      qsItems = flat;
      qsIdx = flat.length ? 0 : -1;
      if (!groups.length) {
        qsRes.innerHTML = `<div class="qs-item muted">No matches for "${esc(raw)}"</div>`;
      } else {
        qsRes.innerHTML = groups
          .map((g) => `<div class="qs-group-lbl">${g.title}</div>${g.html}`)
          .join("");
        syncQsHighlight();
      }
      qsRes.classList.remove("hidden");
    });

    qsInput.addEventListener("keydown", (e) => {
      if (qsRes.classList.contains("hidden") || !qsItems.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        qsIdx = (qsIdx + 1) % qsItems.length;
        syncQsHighlight();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        qsIdx = (qsIdx - 1 + qsItems.length) % qsItems.length;
        syncQsHighlight();
      } else if (e.key === "Enter" && qsIdx >= 0) {
        e.preventDefault();
        activateQsItem(qsItems[qsIdx]);
      } else if (e.key === "Escape") {
        qsRes.classList.add("hidden");
        qsInput.blur();
      }
    });

    qsRes.addEventListener("click", (e) => {
      const item = e.target.closest("[data-qi]");
      if (!item) return;
      activateQsItem(qsItems[Number(item.dataset.qi)]);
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
