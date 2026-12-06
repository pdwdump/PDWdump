// Campaigns & Evasion: identical comment scripts posted by many accounts, ban-evasion chains, and generated usernames.

import { authorHtml, esc, fmtInt } from "../api.js";
import { bindSeg, callout, fmtDateMs, fmtHours, header, kpi, mountSortableTable, segBar, subtabbed } from "./_ui.js";

const TABS = [
  { key: "campaigns", label: "Coordinated Scripts" },
  { key: "chains", label: "Evasion Chains" },
  { key: "names", label: "Generated Names" },
];

function stateLbl(s) {
  if (!s || s === "unprofiled") return `<span class="muted mono" style="font-size:10.5px">few cmts</span>`;
  const col = s === "banned" ? "var(--rose)" : s === "muzzled" ? "var(--orange)" : s === "active" ? "var(--emerald)" : "var(--muted)";
  return `<span class="mono" style="font-size:10.5px;color:${col}">${esc(s)}</span>`;
}

export function createCampaignsView(ctx, nav) {
  const st = subtabbed(TABS, "campaigns");
  const ui = { kind: "raid", open: new Set([0]) };

  function render(el) {
    st.state.container = el;
    st.state.render = render;
    const D = ctx.insights.campaigns;
    const S = D.summary;
    const tab = st.state.tab;
    el.innerHTML = `
      ${header(
        "Campaigns &amp; Evasion",
        "Comment text and exact timestamps are complete in the archive, so identical scripts posted from many accounts, and the throwaway accounts that carry them, can be traced directly."
      )}
      <div class="grid-4" style="margin-bottom:14px">
        ${kpi("Raid campaigns", fmtInt(S.raids), `${fmtInt(S.raid_accounts)} participating accounts`, "var(--rose)")}
        ${kpi("Evasion chains", fmtInt(S.chains), `${fmtInt(S.chain_accounts)} accounts in sequence`, "var(--orange)")}
        ${kpi("Shared scripts", fmtInt(S.scripts), "identical 40+ char texts by 3+ accounts")}
        ${kpi("Generated names", fmtInt(D.name_stats.generated.accounts), `${D.name_stats.generated.removed_pct}% removed · median life ${fmtHours(D.name_stats.generated.median_lifespan_h)}`)}
      </div>
      <div class="card"><div class="card-head">${segBar("cpTabs", TABS, tab)}</div><div id="cpBody"></div></div>
    `;
    bindSeg(el, "cpTabs", (k) => {
      st.setSubtab(k);
      nav?.syncSubtabs?.();
    });
    const body = el.querySelector("#cpBody");
    if (tab === "campaigns") renderCampaigns(body, D);
    else if (tab === "chains") renderChains(body, D);
    else renderNames(body, D);
  }

  function renderCampaigns(body, D) {
    const list = D.campaigns.filter((c) => (ui.kind === "raid" ? c.kind === "raid" : c.kind !== "raid"));
    body.innerHTML = `
      ${callout(
        `<b>Method.</b> Every comment of 40+ characters is normalized (case, punctuation, links stripped) and hashed. Texts posted word-for-word by 3+ different accounts are <i>scripts</i>; scripts that share accounts are merged into one <i>campaign</i>. Accounts with 300+ comments are treated as regulars quoting the text and don't link campaigns. A campaign is marked <b>coordinated</b> when 3+ light accounts take part and most are short-lived (≤72h), carry generated names, or are heavily removed.`
      )}
      ${callout(
        `<b>Why removal rates come from the accounts.</b> The site blanks the text of removed comments, so scripts only match surviving copies. "Acct removed" is the share of <i>all</i> comments by the light accounts that were removed.`,
        true
      )}
      <div style="margin-bottom:10px">${segBar("cpKind", [
        { key: "raid", label: `Coordinated (${D.campaigns.filter((c) => c.kind === "raid").length})` },
        { key: "copypasta", label: `Shared phrases & memes (${D.campaigns.filter((c) => c.kind !== "raid").length})` },
      ], ui.kind)}</div>
      <div id="cpList">${list.map((c) => campaignCard(c)).join("") || '<div class="muted">None.</div>'}</div>
    `;
    bindSeg(body, "cpKind", (k) => {
      ui.kind = k;
      renderCampaigns(body, D);
    });
    body.querySelectorAll("[data-toggle-camp]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = Number(b.dataset.toggleCamp);
        if (ui.open.has(id)) ui.open.delete(id);
        else ui.open.add(id);
        renderCampaigns(body, D);
      })
    );
  }

  function campaignCard(c) {
    const open = ui.open.has(c.rank);
    const light = c.account_rows.filter((a) => !a.heavy);
    const heavy = c.account_rows.filter((a) => a.heavy);
    return `<div class="campaign-card">
      <div class="cc-head">
        <span class="mono muted">#${c.rank + 1}</span>
        ${c.kind === "raid" ? '<span class="pill pill-campaign">coordinated</span>' : '<span class="pill">shared phrase</span>'}
        <b>${fmtInt(c.light_accounts)} accounts</b>
        <span class="mono muted" style="font-size:11.5px">${fmtInt(c.scripts)} script${c.scripts > 1 ? "s" : ""} · ${fmtInt(c.uses)} surviving copies · ${fmtDateMs(c.first_ms)} → ${fmtDateMs(c.last_ms)} (${fmtHours(c.span_h)})</span>
        ${c.short_lived ? `<span class="sig-pill sig-mod">${c.short_lived} short-lived</span>` : ""}
        ${c.generated ? `<span class="sig-pill sig-mod">${c.generated} generated names</span>` : ""}
        <span class="sig-pill ${c.acct_removed_pct >= 30 ? "sig-mod" : ""}">acct removed ${c.acct_removed_pct}%</span>
        ${heavy.length ? `<span class="muted" style="font-size:11px">+${heavy.length} regulars quoting</span>` : ""}
        <button class="btn btn-sm" data-toggle-camp="${c.rank}" style="margin-left:auto">${open ? "Hide accounts" : "Show accounts"}</button>
      </div>
      ${c.texts.slice(0, open ? 6 : 2).map((t) => `<div class="script-text">${esc(t)}</div>`).join("")}
      ${
        open
          ? `<div class="table-wrap" style="margin-top:8px"><table class="data">
              <thead><tr><th>Account</th><th class="num">Script uses</th><th class="num">Total cmts</th><th class="num">Removed</th><th>Active</th><th class="num">Lifespan</th><th>End</th></tr></thead>
              <tbody>${light
                .concat(heavy)
                .map(
                  (a) => `<tr style="${a.heavy ? "opacity:.6" : ""}">
                    <td>${authorHtml(a.author, a.tier)}${a.generated ? ' <span class="sig-pill sig-mod" title="scored.co default-style generated name">gen</span>' : ""}${a.heavy ? ' <span class="muted" style="font-size:10.5px">regular</span>' : ""}</td>
                    <td class="num">${a.uses}</td>
                    <td class="num">${fmtInt(a.total_cmts)}</td>
                    <td class="num">${a.removed_pct >= 30 ? `<span style="color:var(--rose)">${a.removed_pct}%</span>` : a.removed_pct + "%"}</td>
                    <td class="mono muted" style="font-size:11px">${fmtDateMs(a.first_ms, true)} → ${fmtDateMs(a.last_ms, true)}</td>
                    <td class="num">${fmtHours(a.lifespan_h)}</td>
                    <td>${stateLbl(a.end_state)}</td>
                  </tr>`
                )
                .join("")}</tbody></table></div>`
          : ""
      }
    </div>`;
  }

  function renderChains(body, D) {
    body.innerHTML = `
      ${callout(
        `<b>Method.</b> Candidates are accounts that lived ≤30 days and ended banned or muzzled, were heavily removed, or carry a generated name. A later account is linked as a <i>successor</i> if it first appears within 7 days of the predecessor's last comment and either posts the same script (strong) or writes with a closely matching vocabulary (TF-IDF cosine). Each successor keeps only its strongest predecessor; links are shown with their evidence.`
      )}
      ${
        D.chains.length
          ? D.chains
              .map(
                (ch, i) => `<div class="campaign-card">
                  <div class="cc-head">
                    <span class="mono muted">Chain #${i + 1}</span>
                    <b>${ch.length} accounts</b>
                    <span class="mono muted" style="font-size:11.5px">${fmtDateMs(ch.first_ms, true)} → ${fmtDateMs(ch.last_ms, true)} · ${fmtInt(ch.total_cmts)} comments · ${ch.removed_pct}% removed</span>
                  </div>
                  <div class="chain-strip">
                    ${ch.accounts
                      .map((a, j) => {
                        const node = `<div class="chain-node">
                          <div>${authorHtml(a.author, a.tier)}</div>
                          <div class="cn-meta">${fmtDateMs(a.first_ms, true)} → ${fmtDateMs(a.last_ms, true).slice(6)}</div>
                          <div class="cn-meta">${fmtInt(a.cmts)} cmts · ${a.removed_pct}% rem · ${stateLbl(a.end_state)}${a.generated ? " · gen" : ""}</div>
                        </div>`;
                        const link = j < ch.links.length ? `<div class="chain-link">→<br>${esc(ch.links[j].why)}</div>` : "";
                        return node + link;
                      })
                      .join("")}
                  </div>
                </div>`
              )
              .join("")
          : '<div class="muted">No evasion chains detected.</div>'
      }
    `;
  }

  function renderNames(body, D) {
    const ns = D.name_stats;
    body.innerHTML = `
      ${callout(
        `<b>Generated names.</b> New scored.co accounts get a random <span class="mono">adjectiveNoun##</span> name (e.g. <span class="mono">fondClam</span>, <span class="mono">needySmelt7</span>). Keeping it signals an account nobody bothered to personalize. Compared with chosen names, these accounts are removed <b>${(ns.generated.removed_pct / Math.max(0.01, ns.chosen.removed_pct)).toFixed(1)}×</b> as often and live a median <b>${fmtHours(ns.generated.median_lifespan_h)}</b> vs <b>${fmtHours(ns.chosen.median_lifespan_h)}</b>.`
      )}
      <div class="grid-4" style="margin-bottom:12px">
        ${kpi("Generated-name accounts", fmtInt(ns.generated.accounts), `${fmtInt(ns.generated.cmts)} comments`)}
        ${kpi("Removed", `${ns.generated.removed_pct}%`, `vs ${ns.chosen.removed_pct}% for chosen names`, "var(--rose)")}
        ${kpi("Median lifespan", fmtHours(ns.generated.median_lifespan_h), `vs ${fmtHours(ns.chosen.median_lifespan_h)}`)}
        ${kpi("In a raid campaign", fmtInt(D.generated_accounts.filter((a) => a.in_campaign).length), "posted a shared script")}
      </div>
      <div id="genTable"></div>
    `;
    mountSortableTable(body.querySelector("#genTable"), {
      rows: D.generated_accounts,
      sortKey: "last_ms",
      cols: [
        { key: "author", label: "Account", render: (a) => `${authorHtml(a.author, a.tier)}${a.in_campaign ? ' <span class="pill pill-campaign">campaign</span>' : ""}` },
        { key: "cmts", label: "Comments", num: true, render: (a) => fmtInt(a.cmts) },
        { key: "removed_pct", label: "Removed", num: true, render: (a) => (a.removed_pct >= 30 ? `<span style="color:var(--rose)">${a.removed_pct}%</span>` : `${a.removed_pct}%`) },
        { key: "first_ms", label: "First seen", num: true, render: (a) => `<span class="mono muted">${fmtDateMs(a.first_ms, true)}</span>` },
        { key: "last_ms", label: "Last seen", num: true, render: (a) => `<span class="mono muted">${fmtDateMs(a.last_ms, true)}</span>` },
        { key: "lifespan_h", label: "Lifespan", num: true, render: (a) => fmtHours(a.lifespan_h) },
        { key: "end_state", label: "End", render: (a) => stateLbl(a.end_state) },
      ],
    });
  }

  return { render, getSubtabs: st.getSubtabs, getActiveSubtab: st.getActiveSubtab, setSubtab: st.setSubtab };
}
