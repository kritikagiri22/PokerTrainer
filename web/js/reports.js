// Reports view: one decision of a spot on every solved flop, so you can see how often each
// action is taken, and with what equity, as the board changes. The averages count every flop,
// not only the solved ones: each solved flop stands for the flops closest to it.

import { RANKS, cardsHtml, splitCards } from "./cards.js";
import { loadIndex, loadReports, actionText, actionColor, actionLabel } from "./data.js";
import { flopShares } from "./flops.js";
import { spotOptions, spotGroups, shortName } from "./spotlist.js";
import * as AG from "./aggregate.js";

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

const MODES = [["flops", "Each flop"], ["texture", "By texture"], ["spots", "All spots"]];
const state = {
  index: null, spot: null, reports: null, shares: null, decisions: [], key: "Check", sort: { key: "flop", dir: 1 }, filter: "All", seq: 0,
  mode: "flops", grouping: "high", names: null, assigned: null, all: new Map(), allLoading: null, cell: "bets",
};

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
        <div class="tabs" id="rp-mode">${MODES.map(([id, name]) => `<button data-mode="${id}">${name}</button>`).join("")}</div>
        <label data-for="flops texture">Spot <select id="rp-spot">${spotOptions(spots)}</select></label>
        <label data-for="flops texture">Decision <select id="rp-node"></select></label>
        <label data-for="flops">Texture <select id="rp-filter">${TAGS.map((t) => `<option>${t}</option>`).join("")}</select></label>
        <label data-for="texture spots">Group flops by <select id="rp-group">${AG.GROUPINGS.map((g) => `<option value="${g.id}">${g.name}</option>`).join("")}</select></label>
        <label data-for="spots">Show <select id="rp-cell"><option value="bets">How often they c-bet</option><option value="size">How big the c-bets are</option><option value="ev">The raiser's EV</option></select></label>
        <div id="rp-avg" data-for="flops"></div>
        <p class="hint" data-for="flops">Click a column to sort, or a row to open that flop in the Library.</p>
        <p class="hint" data-for="texture">Every one of the 1,755 flops (all 22,100 up to suits) is played with the strategy of its closest solved flop and counts by how often it comes up.</p>
        <p class="hint" data-for="spots">The preflop raiser's first flop decision in every spot: after a check when they're in position. Every flop counts, played as its closest solved flop. Click a row to see that spot by texture.</p>
      </aside>
      <section class="panel"><div class="scroll"><table class="report flops" id="rp-table"></table></div><div id="rp-extra"></div></section>
    </div>`;
  root.querySelector("#rp-mode").onclick = (e) => {
    const mode = e.target.closest("button")?.dataset.mode;
    if (mode) setMode(root, mode, onOpenStudy);
  };
  root.querySelector("#rp-group").onchange = (e) => {
    state.grouping = e.target.value;
    redraw(root, onOpenStudy);
  };
  root.querySelector("#rp-cell").onchange = (e) => {
    state.cell = e.target.value;
    redraw(root, onOpenStudy);
  };
  showControls(root);
  root.querySelector("#rp-spot").onchange = (e) => selectSpot(root, e.target.value, onOpenStudy);
  root.querySelector("#rp-node").onchange = (e) => {
    state.key = e.target.value;
    redraw(root, onOpenStudy);
  };
  root.querySelector("#rp-filter").onchange = (e) => {
    state.filter = e.target.value;
    draw(root, onOpenStudy);
  };
  await selectSpot(root, spots[0].id, onOpenStudy);
}

async function selectSpot(root, spotId, onOpenStudy) {
  const seq = ++state.seq;
  const spot = state.index.spots.find((s) => s.id === spotId);
  root.querySelector("#rp-spot").value = spotId;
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
  state.names = seen;
  state.assigned = null;
  redraw(root, onOpenStudy);
}

function showControls(root) {
  root.querySelectorAll("#rp-mode button").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.mode));
  root.querySelectorAll(".controls [data-for]").forEach((el) => (el.hidden = !el.dataset.for.split(" ").includes(state.mode)));
  root.querySelector("#rp-group").value = state.grouping;
  root.querySelector("#rp-cell").value = state.cell;
  root.querySelector("#rp-table").className = `report ${state.mode === "flops" ? "flops" : "aggregate"}`;
}

function setMode(root, mode, onOpenStudy) {
  state.mode = mode;
  showControls(root);
  redraw(root, onOpenStudy);
}

function redraw(root, onOpenStudy) {
  root.querySelector("#rp-extra").innerHTML = "";
  if (state.mode === "texture") return drawTexture(root);
  if (state.mode === "spots") return drawSpots(root, onOpenStudy);
  return draw(root, onOpenStudy);
}

const pctText = (x, d = 0) => `${(x * 100).toFixed(d)}%`;

/** One decision of the spot over every flop, a row per texture group. */
function drawTexture(root) {
  const { spot, reports } = state;
  const table = root.querySelector("#rp-table");
  table.onclick = null;
  if (!spot || !reports) return;
  state.assigned ??= AG.assignFlops(state.index.flops, spot.flops.map((f) => f.flop).filter((f) => reports[f]));
  const grouping = AG.groupingById(state.grouping);
  const res = AG.aggregate(state.assigned, reports, state.key, grouping);
  if (!res) {
    table.innerHTML = `<tr><td class="hint">No solved flop has this decision.</td></tr>`;
    return;
  }
  const { actions } = res;
  const actor = res.player === "oop" ? spot.oop : spot.ip;
  const hasBets = actions.some((a) => a.type === "bet");
  const hasAggro = actions.some((a) => ["bet", "raise", "allin"].includes(a.type));
  const hasEq = res.all.equity != null;
  const row = (g, cls = "") => `<tr class="${cls}">
      <td>${esc(g.group)}</td>
      <td>${pctText(g.share, 1)}<br><small class="meta">${g.flops} flop${g.flops === 1 ? "" : "s"}, ${g.solved} solved</small></td>
      <td><div class="freqbar">${actions.map((a, i) => `<span style="width:${g.freq[i] * 100}%;background:${actionColor(a, actions)}"></span>`).join("")}</div></td>
      ${actions.map((_, i) => `<td>${pctText(g.freq[i])}</td>`).join("")}
      ${hasAggro ? `<td><b>${pctText(g.bets)}</b></td>` : ""}
      ${hasBets ? `<td>${g.size == null ? "–" : `${g.size.toFixed(0)}%`}</td>` : ""}
      ${hasEq ? `<td>${pctText(g.equity, 1)}</td><td>${g.ev.toFixed(2)}</td>` : ""}
    </tr>`;
  table.innerHTML = `
    <thead><tr><th>${esc(grouping.name)}</th><th title="The share of all flops in this group">Flops</th><th>Strategy</th>
      ${actions.map((a) => `<th><i style="background:${actionColor(a, actions)}"></i>${actionText(a)}</th>`).join("")}
      ${hasAggro ? `<th>${actions.some((a) => a.type === "bet") ? "Bets" : "Raises"} in all</th>` : ""}
      ${hasBets ? `<th title="The average bet, in % of the pot">Average bet</th>` : ""}
      ${hasEq ? `<th>${esc(spot.oop)} equity</th><th>${esc(actor)} EV</th>` : ""}</tr></thead>
    <tbody>${res.groups.map((g) => row(g)).join("")}${row(res.all, "total")}</tbody>`;
  root.querySelector("#rp-extra").innerHTML = textureNotes(res, actor, grouping);
}

/** A few sentences on where the strategy changes most between groups. */
function textureNotes(res, actor, grouping) {
  const big = res.groups.filter((g) => g.share >= 0.03);
  if (big.length < 2 || !res.actions.some((a) => ["bet", "raise", "allin"].includes(a.type))) return "";
  const most = big.reduce((a, b) => (b.bets > a.bets ? b : a));
  const least = big.reduce((a, b) => (b.bets < a.bets ? b : a));
  const sized = big.filter((g) => g.size != null);
  const verb = res.actions.some((a) => a.type === "bet") ? "bets" : "raises";
  let text = `${esc(actor)} ${verb} most on <b>${esc(most.group)}</b> flops (${pctText(most.bets)}) and least on <b>${esc(least.group)}</b> flops (${pctText(least.bets)}), against ${pctText(res.all.bets)} over all flops.`;
  if (sized.length >= 2) {
    const bigger = sized.reduce((a, b) => (b.size > a.size ? b : a));
    const smaller = sized.reduce((a, b) => (b.size < a.size ? b : a));
    if (bigger.size - smaller.size >= 8) text += ` Bets are biggest on ${esc(bigger.group)} flops (${bigger.size.toFixed(0)}% of the pot on average) and smallest on ${esc(smaller.group)} flops (${smaller.size.toFixed(0)}%).`;
  }
  return `<p class="rp-notes">${text}</p>`;
}

/** Every spot's reports, loaded once. */
function loadAllReports(spots) {
  state.allLoading ??= Promise.all(spots.map((s) => loadReports(s.id).then((r) => state.all.set(s.id, r.flops)).catch(() => null)));
  return state.allLoading;
}

/** The c-bet of every spot, a row per spot and a column per texture group. */
async function drawSpots(root, onOpenStudy) {
  const table = root.querySelector("#rp-table");
  const spots = state.index.spots.filter((s) => s.flops.length && AG.cbetKey(s) !== null);
  if (state.all.size < spots.length && !state.allDone) {
    table.innerHTML = `<tr><td class="hint">Loading the reports of ${spots.length} spots…</td></tr>`;
    await loadAllReports(spots);
    state.allDone = true;
    if (state.mode !== "spots") return;
  }
  const grouping = AG.groupingById(state.grouping);
  const cache = (state.cbet ??= new Map());
  if (!cache.has(grouping.id)) cache.set(grouping.id, AG.cbetTable(spots, state.all, state.index.flops, grouping));
  const rows = cache.get(grouping.id);
  if (!rows.length) {
    table.innerHTML = `<tr><td class="hint">No spot has reports yet.</td></tr>`;
    return;
  }
  const groups = grouping.order.filter((name) => rows.some((r) => r.result.groups.some((g) => g.group === name)));
  const value = (g) => (g == null ? null : state.cell === "bets" ? g.bets : state.cell === "size" ? g.size : g.ev);
  const text = (g) => {
    const v = value(g);
    if (v == null) return "–";
    return state.cell === "bets" ? pctText(v) : state.cell === "size" ? `${v.toFixed(0)}%` : v.toFixed(2);
  };
  const vals = rows.flatMap((r) => [r.result.all, ...r.result.groups].map(value)).filter((v) => v != null);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const heat = (g) => {
    const v = value(g);
    if (v == null || hi - lo < 1e-9) return "";
    return `style="--heat:${((v - lo) / (hi - lo)).toFixed(3)}"`;
  };
  const byId = new Map(rows.map((r) => [r.spot.id, r]));
  table.innerHTML = `
    <thead><tr><th>Spot</th><th>Raiser</th><th>All flops</th>${groups.map((g) => `<th title="${esc(g)}">${esc(AG.shortGroup(grouping, g))}</th>`).join("")}</tr></thead>
    ${spotGroups(rows.map((r) => r.spot)).map(([label, list]) => `<tbody>
      <tr class="groupname"><td colspan="${3 + groups.length}">${esc(label)}</td></tr>
      ${list.map((spot) => {
        const r = byId.get(spot.id).result;
        const cell = (g) => `<td class="heat" ${heat(g)}>${text(g)}</td>`;
        return `<tr data-spot="${spot.id}"><td>${esc(shortName(spot))}</td><td>${esc(spot.aggressor)} ${spot.aggressor === spot.oop ? "(OOP)" : "(IP)"}</td>
          ${cell(r.all)}${groups.map((name) => cell(r.groups.find((g) => g.group === name))).join("")}</tr>`;
      }).join("")}
    </tbody>`).join("")}`;
  table.onclick = (e) => {
    const id = e.target.closest("tr[data-spot]")?.dataset.spot;
    if (!id) return;
    state.mode = "texture";
    showControls(root);
    const key = AG.cbetKey(state.index.spots.find((s) => s.id === id));
    selectSpot(root, id, onOpenStudy).then(() => {
      if (state.decisions.includes(key) && state.key !== key) {
        state.key = key;
        root.querySelector("#rp-node").value = key;
        redraw(root, onOpenStudy);
      }
    });
  };
  root.querySelector("#rp-extra").innerHTML = `<p class="rp-notes">${
    state.cell === "bets" ? "How often the preflop raiser bets the flop when they can, over all their hands." :
    state.cell === "size" ? "The raiser's average c-bet in % of the pot, over the hands that bet." :
    "What the raiser's whole range is worth from the flop on, in bb."} Darker cells are higher. Every flop counts, played as its closest solved flop.</p>`;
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
  root.querySelector("#rp-table").onclick = null;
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
}
