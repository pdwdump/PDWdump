// Small shared UI helpers for the insight views (KPI tiles, callouts, sortable tables, subtabs)

import { esc, fmtInt, mountInfiniteList } from "../api.js";

export function kpi(label, val, note = "", color = "") {
  return `<div class="kpi-tile"><div class="kpi-label">${label}</div><div class="kpi-val"${color ? ` style="color:${color}"` : ""}>${val}</div>${note ? `<div class="kpi-note">${note}</div>` : ""}</div>`;
}

export function callout(html, caveat = false) {
  return `<div class="callout${caveat ? " caveat" : ""}" style="margin-bottom:12px">${html}</div>`;
}

export function header(title, sub) {
  return `<div class="view-header"><div><h1 class="view-title">${title}</h1><div class="view-sub">${sub}</div></div></div>`;
}

export function segBar(id, tabs, active) {
  return `<div class="seg-bar" id="${id}">${tabs
    .map((t) => `<button class="seg-btn ${t.key === active ? "active" : ""}" data-k="${esc(t.key)}">${t.label}</button>`)
    .join("")}</div>`;
}

export function bindSeg(root, id, onPick) {
  root.querySelectorAll(`#${id} .seg-btn`).forEach((b) =>
    b.addEventListener("click", () => {
      root.querySelectorAll(`#${id} .seg-btn`).forEach((x) => x.classList.toggle("active", x === b));
      onPick(b.dataset.k);
    })
  );
}

export function fmtDateMs(ms, withTime = false) {
  if (!ms) return "—";
  const iso = new Date(ms).toISOString();
  return withTime ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

export function fmtHours(h) {
  if (h == null) return "—";
  if (h < 1) return `${Math.round(h * 60)}m`;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)}h`;
  return `${Math.round(h / 24)}d`;
}

export function pct(v, digits = 1) {
  return v == null ? "—" : `${Number(v).toFixed(digits)}%`;
}

/**
 * Sortable, infinite-scrolling table.
 * cols: [{ key, label, num?: bool, sort?: (row)=>value, render: (row)=>html, title? }]
 */
export function mountSortableTable(target, { cols, rows, sortKey, sortDir = -1, pageSize = 40, empty = "Nothing to show." }) {
  const st = { key: sortKey, dir: sortDir };
  const draw = () => {
    const col = cols.find((c) => c.key === st.key);
    const getter = col?.sort || ((r) => r[st.key]);
    const sorted = col
      ? [...rows].sort((a, b) => {
          const va = getter(a);
          const vb = getter(b);
          if (typeof va === "string" || typeof vb === "string") return st.dir * String(va ?? "").localeCompare(String(vb ?? ""));
          return st.dir * ((va ?? -Infinity) - (vb ?? -Infinity));
        })
      : rows;
    target.innerHTML = `<div class="mono muted tbl-status" style="font-size:11.5px;margin-bottom:6px"></div>
      <div class="table-wrap sticky-head"><table class="data"><thead><tr>${cols
        .map((c) => {
          const sortable = c.sort !== false;
          const act = st.key === c.key;
          const arr = act ? (st.dir === -1 ? " ↓" : " ↑") : "";
          return `<th class="${c.num ? "num " : ""}${sortable ? "sortable " : ""}${act ? "sorted" : ""}" ${sortable ? `data-sk="${c.key}"` : ""} ${c.title ? `title="${esc(c.title)}"` : ""}>${c.label}${arr}</th>`;
        })
        .join("")}</tr></thead><tbody></tbody></table></div>
      <div class="scroll-sentinel">Loading more…</div>`;
    mountInfiniteList({
      targetEl: target.querySelector("tbody"),
      sentinelEl: target.querySelector(".scroll-sentinel"),
      statusEl: target.querySelector(".tbl-status"),
      items: sorted,
      pageSize,
      emptyHtml: `<tr><td colspan="${cols.length}" class="muted" style="padding:14px">${empty}</td></tr>`,
      renderItem: (r) => `<tr>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${c.render(r)}</td>`).join("")}</tr>`,
    });
    target.querySelectorAll("th[data-sk]").forEach((th) =>
      th.addEventListener("click", () => {
        if (st.key === th.dataset.sk) st.dir *= -1;
        else {
          st.key = th.dataset.sk;
          st.dir = -1;
        }
        draw();
      })
    );
  };
  draw();
}

/** Standard subtab plumbing shared by every insight view. */
export function subtabbed(tabs, initial) {
  const s = { tab: initial, container: null, render: null };
  return {
    state: s,
    getSubtabs: () => tabs,
    getActiveSubtab: () => s.tab,
    setSubtab(key) {
      s.tab = key;
      if (s.container && s.render) s.render(s.container);
    },
  };
}

export function copyLinkBtn(hash, title = "Copy shareable link") {
  return `<button type="button" class="copy-link-btn" data-copy-hash="${esc(hash)}" title="${esc(title)}" aria-label="${esc(title)}">🔗</button>`;
}

export { esc, fmtInt };

/**
 * Expose chosen keys of a view's state object to the URL.
 * spec: { key: "s" | "n" } (string / number). Only values that differ from the state's values at
 * bind time are written; keys absent from a URL are left alone.
 */
export function urlBind(state, spec) {
  const defaults = Object.fromEntries(Object.keys(spec).map((k) => [k, state[k]]));
  return {
    getUrlState() {
      const out = {};
      for (const k of Object.keys(spec)) {
        const v = state[k];
        if (v !== defaults[k] && v != null && v !== "") out[k] = String(v);
      }
      return out;
    },
    setUrlState(obj) {
      for (const [k, type] of Object.entries(spec)) {
        if (!(k in obj)) continue;
        const raw = obj[k];
        state[k] = type === "n" ? (raw === "" || raw == null ? defaults[k] : Number(raw)) : raw;
      }
    },
  };
}
