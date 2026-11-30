// Stack depth tab: one spot from 40bb to 260bb deep, side by side. The numbers are depthguide.js,
// from the solution library (the hosted copy included); depths the library hasn't solved yet are
// shown as such and fill in as their solves land.

import * as G from "./depthguide.js";
import { loadIndex, loadReports, loadSolution, nodeHands } from "./data.js";
import { GROUPINGS, groupingById, shortGroup, cbetKey } from "./aggregate.js";
import { GROUPS, breakdown } from "./coach.js";
import { loadCharts } from "./handdata.js";
import { cardsHtml } from "./cards.js";

const PREFS = "pokertrainer.depthview.v1";

const state = {
  root: null,
  hooks: {},
  index: null,
  families: [],
  family: null,
  grouping: "wet",
  flop: null,
  reports: new Map(), // spot id -> flops obj, or null
  hands: new Map(), // `${spot id}/${flop}` -> group numbers, or null
  charts: null,
  view: null, // what's drawn: {fam, rows, set}
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const num = (x, d = 1) => (x == null ? "–" : (+x).toFixed(d));

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || "{}");
    if (p.family) state.family = p.family;
    if (GROUPINGS.some((g) => g.id === p.grouping)) state.grouping = p.grouping;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ family: state.family, grouping: state.grouping }));
  } catch {}
}

/** hooks: {onOpenStudy(spot, flop)} */
export async function initDepths(root, hooks = {}) {
  state.root = root;
  state.hooks = hooks;
  loadPrefs();
  root.innerHTML = `<div class="depthguide"><p class="hint">Reading the library…</p></div>`;
  root.addEventListener("change", onChange);
  root.addEventListener("click", onClick);
  try {
    state.index = await loadIndex();
  } catch (e) {
    root.querySelector(".depthguide").innerHTML = `<p class="panel error">${esc(e.message)}</p>`;
    return;
  }
  state.families = G.families(state.index);
  if (!state.families.some((f) => f.family === state.family)) state.family = state.families[0]?.family || null;
  await show();
}

async function reportsOf(spot) {
  if (!state.reports.has(spot.id)) {
    state.reports.set(spot.id, loadReports(spot.id).then((r) => r.flops).catch(() => null));
  }
  return state.reports.get(spot.id);
}

/** Loads the family's reports and draws it. */
async function show() {
  const fam = state.families.find((f) => f.family === state.family);
  const box = state.root.querySelector(".depthguide");
  if (!fam) {
    box.innerHTML = `<p class="panel">The library has no spots yet.</p>`;
    return;
  }
  box.innerHTML = layout(fam, `<p class="hint">Loading the solves of ${esc(fam.name)}…</p>`);
  const solved = fam.depths.filter((d) => d.flops > 0);
  const have = await Promise.all(solved.map(async (d) => ({ depth: d.depth, reports: await reportsOf(d.spot) })));
  if (state.family !== fam.family) return;
  const set = G.compareSet(have);
  const grouping = groupingById(state.grouping);
  const rows = fam.depths.map((d) => {
    const used = set.used.includes(d.depth);
    const reports = have.find((h) => h.depth === d.depth)?.reports || null;
    return {
      depth: d.depth, spot: d.spot, flops: d.flops, used, skipped: set.skipped.includes(d.depth),
      facts: d.spot ? G.spotFacts(d.spot) : null,
      stats: used && d.spot ? G.depthStats(d.spot, reports, set.flops, state.index.flops, grouping) : null,
    };
  });
  if (!set.flops.includes(state.flop)) state.flop = set.flops[0] || null;
  state.view = { fam, rows, set };
  box.innerHTML = layout(fam, mainHtml(fam, rows, set));
  loadHandTypes();
  loadPreflop();
}

function layout(fam, main) {
  const byPot = { srp: "Single-raised pots", "3bp": "3-bet pots", "4bp": "4-bet pots" };
  const groups = Object.entries(byPot).map(([pot, label]) => {
    const list = state.families.filter((f) => f.pot === pot);
    return list.length ? `<optgroup label="${label}">${list.map((f) => `<option value="${f.family}" ${f.family === fam?.family ? "selected" : ""}>${esc(f.name)} (${f.solved} of ${f.depths.length} depths)</option>`).join("")}</optgroup>` : "";
  }).join("");
  return `<div class="dg-grid">
    <div class="panel dg-side">
      <label>Spot<select id="dg-family">${groups}</select></label>
      <label>Group flops by<select id="dg-grouping">${GROUPINGS.map((g) => `<option value="${g.id}" ${g.id === state.grouping ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select></label>
      <p class="hint">How one spot plays from 40bb to 260bb deep: the same preflop line, with the preflop chart of each depth and the bet sizes for its stack-to-pot ratio, compared on the flops solved at every depth.</p>
      <p class="hint">The library is solved in runs, so some depths are still empty. They fill in here as their solves land.</p>
    </div>
    <div class="dg-main">${main}</div>
  </div>`;
}

function stripHtml(rows) {
  return `<div class="dg-strip">${rows.map((r) => {
    const cls = !r.spot ? "none" : !r.flops ? "empty" : r.skipped ? "few" : "solved";
    const note = !r.spot ? "not in the library" : !r.flops ? "not solved yet" : r.skipped ? `${r.flops} flops, too few to compare yet` : `${r.flops} flops solved`;
    return `<span class="dg-depth ${cls}"><b>${r.depth}bb</b><small>${note}</small></span>`;
  }).join("")}</div>`;
}

function mainHtml(fam, rows, set) {
  const shown = rows.filter((r) => r.spot);
  const used = rows.filter((r) => r.stats);
  const head = `<div class="panel"><h3>${esc(fam.name)} by stack depth</h3>${stripHtml(rows)}
    <p class="meta">${used.length
      ? `Compared on the ${set.flops.length} flops solved at ${used.length === 1 ? `${used[0].depth}bb` : `every depth with numbers (${used.map((r) => `${r.depth}bb`).join(", ")})`}, each standing in for the flops closest to it, so all 1,755 flops count.`
      : "No depth of this spot has solved flops yet."}</p></div>`;
  const table = tableHtml(fam, shown);
  const notes = G.takeaways(fam, used);
  const take = used.length >= 2
    ? `<div class="panel"><h3>What changes</h3>${notes.length ? `<ul class="dg-notes">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : `<p class="hint">Not much: the numbers below are close at every depth.</p>`}</div>`
    : `<div class="panel"><h3>What changes</h3><p class="hint">Two depths need solved flops before they can be compared. ${used.length === 1 ? `Only ${used[0].depth}bb has them so far.` : ""}</p></div>`;
  return `${head}${take}${table}${textureHtml(fam, used)}<div class="panel" id="dg-hands"></div><div class="panel" id="dg-preflop"></div>`;
}

function tableHtml(fam, rows) {
  if (!rows.length) return "";
  const aggSide = fam.aggressor === fam.oop ? "oop" : "ip";
  const defSide = aggSide === "oop" ? "ip" : "oop";
  const raiseWord = defSide === "oop" ? "Check-raises" : "Raises";
  const cell = (r, f) => {
    if (!r.stats) return `<td class="dg-na">${r.flops ? "few flops" : "not solved"}</td>`;
    return `<td>${f(r.stats)}</td>`;
  };
  const sizes = (s) => s.sizes.map((x) => `${x.pct}%: ${pct(x.share)}`).join("<br>") || "–";
  const line = (label, f, title = "") => `<tr${title ? ` title="${esc(title)}"` : ""}><th>${label}</th>${rows.map((r) => f(r)).join("")}</tr>`;
  return `<div class="panel"><h3>Side by side</h3><div class="dg-scroll"><table class="report dg-table">
    <thead><tr><th></th>${rows.map((r) => `<th>${r.depth}bb</th>`).join("")}</tr></thead>
    <tbody>
      ${line("Stack-to-pot ratio", (r) => `<td>${num(r.facts.spr)}</td>`, "Effective stack ÷ pot on the flop")}
      ${line("Pot, stack (bb)", (r) => `<td>${num(r.facts.pot)}, ${num(r.facts.stack, 0)}</td>`)}
      ${line(`${esc(fam.oop)} range`, (r) => `<td>${Math.round(r.facts.combos.oop)} combos</td>`, "Hands that get to the flop this way, from the depth's preflop chart")}
      ${line(`${esc(fam.ip)} range`, (r) => `<td>${Math.round(r.facts.combos.ip)} combos</td>`)}
      ${line("Flop bet sizes", (r) => `<td>${esc(r.facts.bets?.[aggSide] || "–")}</td>`, "The sizes the solver could use (the library picks them by SPR)")}
      <tr class="dg-sep"><th colspan="${rows.length + 1}">The ${esc(fam.aggressor)}'s c-bet</th></tr>
      ${line("C-bets", (r) => cell(r, (s) => `<b>${pct(s.cbet)}</b>`))}
      ${line("Size used", (r) => cell(r, sizes), "Share of the c-bets at each size")}
      ${line("Average size", (r) => cell(r, (s) => (s.size == null ? "–" : `${Math.round(s.size)}% pot`)))}
      <tr class="dg-sep"><th colspan="${rows.length + 1}">The ${esc(fam.caller)} facing it</th></tr>
      ${line("Folds", (r) => cell(r, (s) => pct(s.fold)))}
      ${line("Calls", (r) => cell(r, (s) => pct(s.call)))}
      ${line(raiseWord, (r) => cell(r, (s) => pct(s.raise)))}
      <tr class="dg-sep"><th colspan="${rows.length + 1}">Who has what</th></tr>
      ${line(`${esc(fam.oop)} equity`, (r) => cell(r, (s) => pct(s.equity)))}
      ${line("EV (bb), OOP / IP", (r) => cell(r, (s) => (s.ev ? `${num(s.ev.oop)} / ${num(s.ev.ip)}` : "–")), "Each player's share of the pot's value on the flop, in big blinds")}
    </tbody></table></div></div>`;
}

function textureHtml(fam, used) {
  if (!used.length) return "";
  const grouping = groupingById(state.grouping);
  const names = grouping.order.filter((g) => used.some((r) => r.stats.textures.groups.some((x) => x.group === g)));
  const cell = (g) => {
    if (!g) return `<td class="dg-na">–</td>`;
    const v = Math.round(g.bets * 100);
    return `<td class="dg-heat" style="--v:${v}%">${v}%</td>`;
  };
  return `<div class="panel"><h3>C-bets by flop <small>${esc(grouping.name.toLowerCase())}</small></h3><div class="dg-scroll"><table class="report dg-table">
    <thead><tr><th></th>${used.map((r) => `<th>${r.depth}bb</th>`).join("")}</tr></thead>
    <tbody>${names.map((n) => `<tr><th>${esc(shortGroup(grouping, n))}</th>${used.map((r) => cell(r.stats.textures.groups.find((x) => x.group === n))).join("")}</tr>`).join("")}
      <tr class="dg-total"><th>All flops</th>${used.map((r) => cell(r.stats.textures.all)).join("")}</tr></tbody></table></div>
    <p class="hint">How often the ${esc(fam.aggressor)} c-bets on each kind of flop at each depth.</p></div>`;
}

// ---- Hand types on one flop --------------------------------------------------------------------

async function loadHandTypes() {
  const el = state.root.querySelector("#dg-hands");
  const v = state.view;
  if (!el || !v) return;
  const used = v.rows.filter((r) => r.stats);
  if (!used.length || !state.flop) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const flop = state.flop;
  const pick = `<label class="dg-flop">Flop <select id="dg-flop">${v.set.flops.map((f) => `<option ${f === flop ? "selected" : ""}>${f}</option>`).join("")}</select></label>`;
  el.innerHTML = `<h3>Hand types on one flop</h3>${pick}<p class="hint">Loading the solves…</p>`;
  const results = await Promise.all(used.map(async (r) => [r.depth, await handTypes(r.spot, flop)]));
  if (state.flop !== flop || state.view !== v) return;
  const aggName = v.fam.aggressor;
  const cell = (x, g) => {
    if (!x) return `<td class="dg-na">–</td>`;
    const s = x.groups[g.id];
    if (!s || s.share < 0.005) return `<td class="dg-na">none</td>`;
    const b = Math.round(s.bet * 100);
    return `<td class="dg-heat" style="--v:${b}%">${b}%<small>${Math.round(s.share * 100)}% of range</small></td>`;
  };
  el.innerHTML = `<h3>Hand types on one flop</h3>${pick} ${cardsHtml(flop)}
    <div class="dg-scroll"><table class="report dg-table"><thead><tr><th></th>${results.map(([d]) => `<th>${d}bb</th>`).join("")}</tr></thead>
    <tbody>${GROUPS.map((g) => `<tr><th>${esc(g.name)}</th>${results.map(([, x]) => cell(x, g)).join("")}</tr>`).join("")}
      <tr class="dg-total"><th>Whole range</th>${results.map(([, x]) => (x ? `<td class="dg-heat" style="--v:${Math.round(x.all * 100)}%">${pct(x.all)}</td>` : `<td class="dg-na">–</td>`)).join("")}</tr></tbody></table></div>
    <p class="hint">How often the ${esc(aggName)} c-bets each kind of hand on this flop, and how much of their range it is. <button class="link" data-act="study">Open it in the Library</button></p>`;
}

/** The aggressor's c-bet on one flop by hand group: {all, groups: {id: {bet, share}}}. */
async function handTypes(spot, flop) {
  const k = `${spot.id}/${flop}`;
  if (!state.hands.has(k)) {
    state.hands.set(k, loadSolution(spot.id, flop).then((sol) => {
      const key = cbetKey(spot);
      const node = key === "" ? sol.root : sol.byPath.get(key);
      if (!node) return null;
      const hands = nodeHands(node);
      const board = flop;
      const all = hands.map((h) => ({ combo: h.combo, w: h.reach }));
      const bet = hands.map((h) => ({ combo: h.combo, w: h.reach * G.aggressiveShare(node.actions, h.strat) }));
      const A = breakdown(all, board);
      const Bt = breakdown(bet, board);
      const groups = {};
      for (const g of GROUPS) {
        const share = A.shares[g.id];
        const inGroup = share * A.total;
        groups[g.id] = { share, bet: inGroup > 1e-9 ? (Bt.shares[g.id] * Bt.total) / inGroup : 0 };
      }
      return { all: A.total ? Bt.total / A.total : 0, groups };
    }).catch(() => null));
  }
  return state.hands.get(k);
}

// ---- Preflop -----------------------------------------------------------------------------------

async function loadPreflop() {
  const el = state.root.querySelector("#dg-preflop");
  if (!el) return;
  state.charts ??= await loadCharts().catch(() => []);
  const list = G.preflopByDepth(state.charts);
  if (!list.length) {
    el.hidden = true;
    return;
  }
  const names = [...new Map(list.flatMap((c) => c.checks.map((x) => [x.id, x.name]))).entries()];
  const cell = (c, id) => {
    const x = c.checks.find((y) => y.id === id);
    if (!x) return `<td class="dg-na">–</td>`;
    const opens = id.endsWith("_open");
    return `<td>${opens ? `<b>${pct(x.raise)}</b>` : `<b>${pct(x.play)}</b><small>call ${pct(x.call)} · raise ${pct(x.raise)}</small>`}</td>`;
  };
  el.innerHTML = `<h3>Preflop by stack depth</h3>
    <div class="dg-scroll"><table class="report dg-table"><thead><tr><th></th>${list.map((c) => `<th>${esc(c.name)}</th>`).join("")}</tr></thead>
    <tbody>${names.map(([id, name]) => `<tr><th>${esc(name)}</th>${list.map((c) => cell(c, id)).join("")}</tr>`).join("")}</tbody></table></div>
    <p class="hint">How often each preflop chart plays the hands that reach these spots (opens: how often it opens; facing a raise: how often it continues). Compare charts with the same rake: rake makes every chart tighter.</p>`;
}

// ---- Events ------------------------------------------------------------------------------------

function onChange(e) {
  const t = e.target;
  if (t.id === "dg-family") {
    state.family = t.value;
    state.flop = null;
    savePrefs();
    show();
  } else if (t.id === "dg-grouping") {
    state.grouping = t.value;
    savePrefs();
    show();
  } else if (t.id === "dg-flop") {
    state.flop = t.value;
    loadHandTypes();
  }
}

function onClick(e) {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  if (b.dataset.act === "study") {
    const v = state.view;
    const r = v?.rows.filter((x) => x.stats).at(-1);
    if (r && state.flop) state.hooks.onOpenStudy?.(r.spot, state.flop);
  }
}
