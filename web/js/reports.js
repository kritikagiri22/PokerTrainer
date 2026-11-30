// Reports view: one decision of a spot on every solved flop, so you can see how often each
// action is taken, and with what equity, as the board changes. The averages count every flop,
// not only the solved ones: each solved flop stands for the flops closest to it.

import { RANKS, cardsHtml, splitCards } from "./cards.js";
import { loadIndex, loadReports, actionText, actionColor, actionLabel } from "./data.js";
import { flopShares } from "./flops.js";
import { depthPicker } from "./spotlist.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const TAGS = ["All", "Rainbow", "Two-tone", "Monotone", "Paired", "Connected", "A-high", "Broadway-high", "Middle", "Low"];

/** Texture tags for a flop like "Ks7d2c". */
export function flopTextures(flop) {
  const cards = splitCards(flop);
  const ranks = cards.map((c) => RANKS.indexOf(c[0])).sort((a, b) => a - b); // 0 = ace
  const suits = new Set(cards.map((c) => c[1])).size;
  const tags = [];
  tags.push(suits === 1 ? "Monotone" : suits === 2 ? "Two-tone" : "Rainbow");
  if (new Set(ranks).size < 3) tags.push("Paired");
  const high = ranks[0];
  tags.push(high === 0 ? "A-high" : high <= 3 ? "Broadway-high" : high <= 6 ? "Middle" : "Low");
  // Connected: all three ranks fit in a 5-rank window (straight possible), counting the wheel.
  const distinct = [...new Set(ranks)];
  const span = (rs) => Math.max(...rs) - Math.min(...rs);
  const wheel = distinct.map((r) => (r === 0 ? 13 : r));
  if (distinct.length === 3 && (span(distinct) <= 4 || span(wheel) <= 4)) tags.push("Connected");
  return tags;
}

const state = { index: null, spot: null, reports: null, shares: null, decisions: [], key: "Check", sort: { key: "flop", dir: 1 }, filter: "All", seq: 0 };

export async function initReports(root, { onOpenStudy }) {
  const index = await loadIndex();
  state.index = index;
  const spots = index.spots.filter((s) => s.flops.length);
  if (!spots.length) {
    root.innerHTML = `<p class="panel">No solved flops yet. Run <code>python3 scripts/build_library.py</code>.</p>`;
    return;
  }
  root.innerHTML = `
    <div class="reports">
      <aside class="panel controls">
        <label>Stacks <select id="rp-depth"></select></label>
        <label>Spot <select id="rp-spot"></select></label>
        <label>Decision <select id="rp-node"></select></label>
        <label>Texture <select id="rp-filter">${TAGS.map((t) => `<option>${t}</option>`).join("")}</select></label>
        <div id="rp-avg"></div>
        <div id="rp-depths"></div>
        <p class="hint">Click a column to sort, or a row to open that flop in Study.</p>
      </aside>
      <section class="panel"><div class="scroll"><table class="report flops" id="rp-table"></table></div></section>
    </div>`;
  state.picker = depthPicker(root.querySelector("#rp-depth"), root.querySelector("#rp-spot"), spots,
    (id) => selectSpot(root, id, onOpenStudy));
  root.querySelector("#rp-node").onchange = (e) => {
    state.key = e.target.value;
    draw(root, onOpenStudy);
  };
  root.querySelector("#rp-filter").onchange = (e) => {
    state.filter = e.target.value;
    draw(root, onOpenStudy);
  };
  await selectSpot(root, root.querySelector("#rp-spot").value || spots[0].id, onOpenStudy);
}

async function selectSpot(root, spotId, onOpenStudy) {
  const seq = ++state.seq;
  const spot = state.index.spots.find((s) => s.id === spotId);
  state.picker?.setSpot(spotId);
  const table = root.querySelector("#rp-table");
  table.innerHTML = `<tr><td class="hint">Loading…</td></tr>`;
  let reports;
  try {
    reports = (await loadReports(spotId)).flops;
  } catch (e) {
    if (seq === state.seq) table.innerHTML = `<tr><td class="error">${esc(e.message)}</td></tr>`;
    return;
  }
  if (seq !== state.seq) return;
  state.spot = spot;
  state.reports = reports;
  state.shares = flopShares(spot.flops.map((f) => f.flop).filter((f) => reports[f]), state.index.flops);

  // Every decision with a choice, on any flop, in the order of the tree.
  const seen = new Map();
  for (const { flop } of spot.flops) {
    for (const [key, node] of Object.entries(reports[flop]?.nodes || {})) {
      if (!seen.has(key)) seen.set(key, node);
    }
  }
  state.decisions = [...seen.keys()].filter((k) => seen.get(k).actions.length > 1).sort((a, b) => depth(a) - depth(b));
  if (!state.decisions.includes(state.key)) state.key = state.decisions.includes("Check") ? "Check" : state.decisions[0];
  const name = (p) => (p === "oop" ? spot.oop : spot.ip);
  const sel = root.querySelector("#rp-node");
  sel.innerHTML = state.decisions.map((k) => `<option value="${esc(k)}">${esc(lineName(k, seen, name))}</option>`).join("");
  sel.value = state.key;
  draw(root, onOpenStudy);
}

const depth = (key) => (key ? key.split(" / ").length : 0);

/** "BB checks, BTN bets 33%: BB to act" for a decision's path key. */
function lineName(key, nodes, name) {
  const node = nodes.get(key);
  if (!key) return `${name(node.player)} first to act`;
  const labels = key.split(" / ");
  const steps = labels.map((label, i) => {
    const actor = nodes.get(labels.slice(0, i).join(" / "));
    const a = actor?.actions.find((x) => actionLabel(x) === label);
    return actor && a ? `${name(actor.player)} ${verb(a)}` : label;
  });
  return `${steps.join(", ")}: ${name(node.player)} to act`;
}

function verb(a) {
  switch (a.type) {
    case "check": return "checks";
    case "call": return "calls";
    case "fold": return "folds";
    case "bet": return `bets ${a.pct}%`;
    case "raise": return `raises to ${a.to_bb}bb`;
    case "allin": return "goes all-in";
    default: return a.type;
  }
}

function draw(root, onOpenStudy) {
  const { spot, reports, shares } = state;
  const rows = spot.flops
    .map(({ flop }) => ({ flop, node: reports[flop]?.nodes?.[state.key] }))
    .filter((r) => r.node)
    .map(({ flop, node }) => ({ flop, tags: flopTextures(flop), share: shares.get(flop) || 0, ...node }))
    .filter((r) => state.filter === "All" || r.tags.includes(state.filter));
  const table = root.querySelector("#rp-table");
  if (!rows.length) {
    table.innerHTML = `<tr><td class="hint">No flops match.</td></tr>`;
    root.querySelector("#rp-avg").innerHTML = "";
    return;
  }

  // Columns come from the first row: a spot has the same sizes on every flop.
  const actions = rows[0].actions;
  const col = (r, i) => r.freq[i] ?? 0;
  const hasEq = rows.every((r) => r.equity);
  const { key, dir } = state.sort;
  const value = (r) => {
    if (key === "flop") return splitCards(r.flop).map((c) => String(RANKS.indexOf(c[0])).padStart(2, "0")).join(",");
    if (key === "eq") return r.equity?.[0] ?? 0;
    if (key === "ev") return r.ev_bb?.[r.player === "oop" ? 0 : 1] ?? 0;
    if (key === "share") return r.share;
    return col(r, +key);
  };
  rows.sort((a, b) => (value(a) < value(b) ? -dir : value(a) > value(b) ? dir : 0));

  const actor = rows[0].player === "oop" ? spot.oop : spot.ip;
  const arrow = (k) => (state.sort.key === String(k) ? (state.sort.dir > 0 ? " ▲" : " ▼") : "");
  table.innerHTML = `
    <thead><tr>
      <th data-sort="flop">Flop${arrow("flop")}</th>
      <th>Texture</th>
      <th>Strategy</th>
      ${actions.map((a, i) => `<th data-sort="${i}"><i style="background:${actionColor(a, actions)}"></i>${actionText(a)}${arrow(i)}</th>`).join("")}
      ${hasEq ? `<th data-sort="eq">${esc(spot.oop)} equity${arrow("eq")}</th><th data-sort="ev">${esc(actor)} EV${arrow("ev")}</th>` : ""}
      <th data-sort="share" title="The share of all flops closest to this one: its weight in the averages">Weight${arrow("share")}</th>
    </tr></thead>
    <tbody>${rows
      .map((r) => `<tr data-flop="${r.flop}">
        <td>${cardsHtml(r.flop, "tiny")}</td>
        <td class="tags">${r.tags.join(", ")}</td>
        <td><div class="freqbar">${actions.map((a, i) => `<span style="width:${col(r, i) * 100}%;background:${actionColor(a, actions)}"></span>`).join("")}</div></td>
        ${actions.map((_, i) => `<td>${(col(r, i) * 100).toFixed(0)}%</td>`).join("")}
        ${hasEq ? `<td>${(r.equity[0] * 100).toFixed(1)}%</td><td>${r.ev_bb[r.player === "oop" ? 0 : 1].toFixed(2)}</td>` : ""}
        <td>${(r.share * 100).toFixed(1)}%</td>
      </tr>`)
      .join("")}</tbody>`;

  table.querySelector("thead").onclick = (e) => {
    const k = e.target.closest("th")?.dataset.sort;
    if (k === undefined) return;
    state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : k === "flop" ? 1 : -1 };
    draw(root, onOpenStudy);
  };
  table.querySelector("tbody").onclick = (e) => {
    const flop = e.target.closest("tr")?.dataset.flop;
    if (flop) onOpenStudy(spot.id, flop, state.key ? state.key.split(" / ") : []);
  };

  // Each flop weighs as much as the share of all flops closest to it.
  const shareSum = rows.reduce((s, r) => s + r.share, 0);
  const weight = (r) => (shareSum > 0 ? r.share / shareSum : 1 / rows.length);
  const avg = actions.map((_, i) => rows.reduce((s, r) => s + weight(r) * col(r, i), 0));
  const covered = state.filter === "All" ? "every flop" : `every ${state.filter.toLowerCase()} flop`;
  root.querySelector("#rp-avg").innerHTML = `
    <h3>${state.filter === "All" ? "All flops" : `${state.filter} flops`} <small>${rows.length} solved</small></h3>
    <div class="freqbar">${actions.map((a, i) => `<span style="width:${avg[i] * 100}%;background:${actionColor(a, actions)}"></span>`).join("")}</div>
    ${actions.map((a, i) => `<div class="avgrow"><i style="background:${actionColor(a, actions)}"></i>${actionText(a)}<b>${(avg[i] * 100).toFixed(1)}%</b></div>`).join("")}
    <p class="hint">${esc(actor)}'s strategy over ${covered}: each solved flop counts for the flops closest to it (the Weight column).</p>`;
  drawDepths(root);
}

/** A strategy averaged over a spot's solved flops at one decision, each flop weighted by its
 * share of all flops: {actions, avg, n} or null when no flop has that decision. */
function averageOf(spot, reports, key, filter) {
  const shares = flopShares(spot.flops.map((f) => f.flop).filter((f) => reports[f]), state.index.flops);
  const rows = spot.flops
    .map(({ flop }) => ({ flop, node: reports[flop]?.nodes?.[key] }))
    .filter((r) => r.node && (filter === "All" || flopTextures(r.flop).includes(filter)));
  if (!rows.length) return null;
  const sum = rows.reduce((t, r) => t + (shares.get(r.flop) || 0), 0);
  const w = (r) => (sum > 0 ? (shares.get(r.flop) || 0) / sum : 1 / rows.length);
  const actions = rows[0].node.actions;
  return { actions, avg: actions.map((_, i) => rows.reduce((t, r) => t + w(r) * (r.node.freq[i] ?? 0), 0)), n: rows.length };
}

/** The same decision at every depth the spot is solved at: how the strategy moves as stacks deepen. */
async function drawDepths(root) {
  const el = root.querySelector("#rp-depths");
  const { spot, key, filter } = state;
  const family = state.index.spots
    .filter((s) => s.family === spot.family && s.flops.length)
    .sort((a, b) => a.depth_bb - b.depth_bb);
  if (family.length < 2) {
    el.innerHTML = "";
    return;
  }
  const seq = state.seq;
  const rows = await Promise.all(family.map(async (s) => {
    try {
      const reports = s.id === spot.id ? state.reports : (await loadReports(s.id)).flops;
      return { s, a: averageOf(s, reports, key, filter) };
    } catch {
      return { s, a: null };
    }
  }));
  if (seq !== state.seq || key !== state.key || filter !== state.filter) return;
  const line = (a) => a.actions.map((x, i) => `${actionText(x)} ${(a.avg[i] * 100).toFixed(0)}%`).join(" · ");
  el.innerHTML = `<h3>By stack depth <small>this decision</small></h3>
    ${rows.map(({ s, a }) => `<div class="depthrow${s.id === spot.id ? " current" : ""}">
      <b>${s.depth_bb}bb</b>
      ${a ? `<div class="freqbar" title="${esc(line(a))}">${a.actions.map((x, i) => `<span style="width:${a.avg[i] * 100}%;background:${actionColor(x, a.actions)}"></span>`).join("")}</div>
      <small>${esc(line(a))} · ${a.n} flops</small>` : `<small>Not in this tree</small>`}
    </div>`).join("")}
    <p class="hint">Each depth is its own solve, from that depth's preflop ranges and bet sizes. The sizes can differ between depths.</p>`;
}
