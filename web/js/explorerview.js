// Ranges tab: range against range on any board. Pick a pot (a presolved spot, a line of a
// preflop chart, or two ranges you type), a board, and see each range's equity, its equity
// distribution, who has the nut advantage, the hand types in each range, the turn or river
// cards that help each side, and which flop textures favor whom.

import { parseRange, cardsHtml, splitCards } from "./cards.js";
import { loadIndex } from "./data.js";
import { renderGrid } from "./grid.js";
import { SEATS, CLASSES, COMBOS, findLine, walk, rangeString, rangeCombos as packCombos } from "./pfpack.js";
import { textureText } from "./coach.js";
import { CATEGORIES, TEXTURES, textureOf } from "./simplify.js";
import * as X from "./explorer.js";

const PREFS = "pokertrainer.explorer.v1";
const RANKS = "AKQJT98765432";
const SUITS = "shdc";

/** Heads-up pots of a preflop chart: [name, steps]. Seats in between fold. */
export const POTS = [
  ["BTN open, BB call", [[3, "raise"], [5, "call"]]],
  ["CO open, BB call", [[2, "raise"], [5, "call"]]],
  ["HJ open, BB call", [[1, "raise"], [5, "call"]]],
  ["UTG open, BB call", [[0, "raise"], [5, "call"]]],
  ["SB open, BB call", [[4, "raise"], [5, "call"]]],
  ["CO open, BTN call", [[2, "raise"], [3, "call"]]],
  ["HJ open, CO call", [[1, "raise"], [2, "call"]]],
  ["UTG open, BTN call", [[0, "raise"], [3, "call"]]],
  ["BTN open, BB 3-bet, BTN call", [[3, "raise"], [5, "raise"], [3, "call"]]],
  ["BTN open, SB 3-bet, BTN call", [[3, "raise"], [4, "raise"], [3, "call"]]],
  ["CO open, BTN 3-bet, CO call", [[2, "raise"], [3, "raise"], [2, "call"]]],
  ["CO open, BB 3-bet, CO call", [[2, "raise"], [5, "raise"], [2, "call"]]],
  ["SB open, BB 3-bet, SB call", [[4, "raise"], [5, "raise"], [4, "call"]]],
  ["BTN open, BB 3-bet, BTN 4-bet, BB call", [[3, "raise"], [5, "raise"], [3, "raise"], [5, "call"]]],
  ["CO open, BTN 3-bet, CO 4-bet, BTN call", [[2, "raise"], [3, "raise"], [2, "raise"], [3, "call"]]],
];

/**
 * Where a heads-up line of a chart reaches the flop: {players: [oop, ip], reach, pot, stack} or
 * null (the line isn't in the chart, or more than two players see the flop).
 */
export function chartPot(pack, steps) {
  const history = findLine(pack, steps);
  if (!history) return null;
  // Fold everyone still to act until the flop.
  let at = walk(pack, history);
  while (at && at.node && !at.node.t) {
    const i = at.node.a.findIndex((a) => a[0] === "fold");
    if (i < 0) return null;
    history.push(i);
    at = walk(pack, history);
  }
  if (!at || at.node?.t !== "flop" || at.node.p.length !== 2 || !(at.node.spr > 0)) return null;
  const [oop, ip] = at.node.p;
  return {
    players: [oop, ip],
    ranges: [rangeString(at.reach[oop]), rangeString(at.reach[ip])],
    combos: [packCombos(at.reach[oop]), packCombos(at.reach[ip])],
    pot: at.node.pot,
    stack: pack.config.stack_bb - at.invested[oop],
    spr: at.node.spr,
    rake: pack.config.rake,
    history,
  };
}

const state = {
  root: null,
  onOpenSolver: null,
  index: null,
  charts: [],
  packs: new Map(),
  source: null,
  pot: null, // {pot, stack, rake, pot_type} of the source, for the Postflop solver
  result: null,
  inputs: null, // the inputs the result was computed from
  cls: null,
  survey: null,
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x, d = 0) => (x == null ? "–" : `${(x * 100).toFixed(d)}%`);
const signed = (x, d = 1) => {
  const v = Math.abs(x * 100).toFixed(d);
  return +v === 0 ? v : `${x >= 0 ? "+" : "−"}${v}`;
};
const bb = (x) => `${Math.round(x * 100) / 100}bb`;

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS) || "null");
  } catch {
    return null;
  }
}

function savePrefs() {
  try {
    const $ = (id) => state.root.querySelector(id);
    localStorage.setItem(PREFS, JSON.stringify({
      source: $("#ex-source").value, a: $("#ex-a").value, b: $("#ex-b").value,
      aName: $("#ex-a-name").value, bName: $("#ex-b-name").value, board: $("#ex-board").value,
    }));
  } catch {}
}

async function loadPack(id) {
  if (!state.packs.has(id)) {
    const meta = state.charts.find((c) => c.id === id);
    state.packs.set(id, fetch(`data/preflop/${meta.file}`).then((r) => {
      if (!r.ok) throw new Error(`Couldn't load the chart ${meta.name}.`);
      return r.json();
    }));
  }
  return state.packs.get(id);
}

function sourceOptions() {
  const lib = (state.index?.spots || []).map((s) => `<option value="lib:${esc(s.id)}">${esc(s.name)}</option>`).join("");
  const charts = state.charts.map((c) => `<optgroup label="Preflop chart: ${esc(c.name)}">${POTS.map(([name], i) =>
    `<option value="chart:${esc(c.id)}:${i}">${esc(name)}</option>`).join("")}</optgroup>`).join("");
  return `<option value="custom">Your own ranges</option>${lib ? `<optgroup label="Presolved spots">${lib}</optgroup>` : ""}${charts}`;
}

export async function initExplorer(root, { onOpenSolver } = {}) {
  state.root = root;
  state.onOpenSolver = onOpenSolver || null;
  const [index, charts] = await Promise.all([
    loadIndex().catch(() => ({ spots: [] })),
    fetch("data/preflop/index.json").then((r) => (r.ok ? r.json() : { packs: [] })).then((x) => x.packs || []).catch(() => []),
  ]);
  state.index = index;
  state.charts = charts;
  root.innerHTML = `
    <div class="explorer">
      <aside class="panel controls ex-controls">
        <h3>Range vs range</h3>
        <label>Pot <select id="ex-source">${sourceOptions()}</select></label>
        <p id="ex-pot" class="meta"></p>
        <div class="row2">
          <label>First <input id="ex-a-name" maxlength="12"></label>
          <label>Second <input id="ex-b-name" maxlength="12"></label>
        </div>
        <label><span class="ex-dot ex-a"></span><span id="ex-a-label">First</span>'s range <textarea id="ex-a" rows="3" spellcheck="false"></textarea></label>
        <label><span class="ex-dot ex-b"></span><span id="ex-b-label">Second</span>'s range <textarea id="ex-b" rows="3" spellcheck="false"></textarea></label>
        <label>Board <input id="ex-board" placeholder="Ks7d2c" autocomplete="off" spellcheck="false"></label>
        <div class="ex-deal">
          <button class="secondary" data-deal="flop">Random flop</button>
          <button class="secondary" data-deal="turn">Turn</button>
          <button class="secondary" data-deal="river">River</button>
          <button class="secondary" data-deal="back">Back</button>
        </div>
        <button class="primary" id="ex-run">Compare</button>
        <p id="ex-error" class="error" hidden></p>
        <p class="hint">Ranges in solver syntax (AA,AKs,AQs:0.5,KQo-KTo). Equities are exact over every turn and river, with card removal.
          The first range is out of position when the pot comes from a spot or a chart.</p>
        <div id="ex-solver"></div>
      </aside>
      <div id="ex-out" class="ex-out"></div>
    </div>`;
  const $ = (id) => root.querySelector(id);
  const prefs = loadPrefs();
  const sel = $("#ex-source");
  const first = sel.querySelector('option[value^="lib:"]') || sel.querySelector('option[value^="chart:"]');
  sel.value = prefs?.source && sel.querySelector(`option[value="${CSS.escape(prefs.source)}"]`) ? prefs.source : first ? first.value : "custom";
  sel.onchange = async () => {
    await applySource(sel.value);
    run();
  };
  for (const side of ["a", "b"]) {
    $(`#ex-${side}-name`).oninput = () => names();
    $(`#ex-${side}`).oninput = () => {
      if (sel.value !== "custom") {
        sel.value = "custom";
        state.pot = null;
        potInfo();
      }
    };
  }
  $("#ex-board").onkeydown = (e) => e.key === "Enter" && run();
  $("#ex-run").onclick = () => run();
  root.querySelectorAll("[data-deal]").forEach((b) => (b.onclick = () => deal(b.dataset.deal)));
  $("#ex-out").onclick = onOutClick;

  if (prefs && sel.value === prefs.source && prefs.source === "custom") {
    $("#ex-a").value = prefs.a || "";
    $("#ex-b").value = prefs.b || "";
    $("#ex-a-name").value = prefs.aName || "OOP";
    $("#ex-b-name").value = prefs.bName || "IP";
    names();
  } else await applySource(sel.value);
  $("#ex-board").value = prefs?.board || "Ks7d2c";
  run();
}

function names() {
  const $ = (id) => state.root.querySelector(id);
  $("#ex-a-label").textContent = $("#ex-a-name").value || "First";
  $("#ex-b-label").textContent = $("#ex-b-name").value || "Second";
}

function potInfo() {
  const $ = (id) => state.root.querySelector(id);
  const p = state.pot;
  $("#ex-pot").textContent = p ? `${p.description}. Pot ${bb(p.pot_bb)}, ${bb(p.stack_bb)} behind${p.rake?.rate ? `, ${+(p.rake.rate * 100).toFixed(2)}% rake` : ""}.` : "";
  const box = $("#ex-solver");
  box.innerHTML = p && state.onOpenSolver ? `<button class="secondary" id="ex-open">Solve this board in the Postflop solver</button>` : "";
  const open = box.querySelector("#ex-open");
  if (open) open.onclick = () => state.onOpenSolver({ ...p, ranges: { oop: $("#ex-a").value, ip: $("#ex-b").value } }, $("#ex-board").value.replace(/\s+/g, ""));
}

async function applySource(value) {
  const $ = (id) => state.root.querySelector(id);
  const set = (aName, bName, a, b, pot) => {
    $("#ex-a-name").value = aName;
    $("#ex-b-name").value = bName;
    $("#ex-a").value = a;
    $("#ex-b").value = b;
    state.pot = pot;
    names();
    potInfo();
  };
  error("");
  if (value.startsWith("lib:")) {
    const s = state.index.spots.find((x) => x.id === value.slice(4));
    if (!s) return;
    set(s.oop, s.ip, s.ranges.oop, s.ranges.ip, { oop: s.oop, ip: s.ip, pot_bb: s.pot_bb, stack_bb: s.stack_bb, rake: s.rake, pot_type: s.id.endsWith("3bp") ? "3bp" : "srp", description: s.name });
  } else if (value.startsWith("chart:")) {
    const [, id, i] = value.split(":");
    const meta = state.charts.find((c) => c.id === id);
    $("#ex-pot").textContent = "Loading the chart…";
    let pack;
    try {
      pack = await loadPack(id);
    } catch (e) {
      error(e.message);
      return;
    }
    const [name, steps] = POTS[+i];
    const p = chartPot(pack, steps);
    if (!p) {
      error(`${meta.name} has no ${name} pot.`);
      $("#ex-pot").textContent = "";
      return;
    }
    const [oop, ip] = p.players;
    set(SEATS[oop], SEATS[ip], p.ranges[0], p.ranges[1], {
      oop: SEATS[oop], ip: SEATS[ip], pot_bb: Math.round(p.pot * 100) / 100, stack_bb: Math.round(p.stack * 100) / 100, rake: p.rake,
      pot_type: steps.filter((s) => s[1] === "raise").length >= 2 ? "3bp" : "srp", description: `${name} (${meta.name})`,
    });
  } else {
    state.pot = null;
    potInfo();
  }
}

function error(text) {
  const el = state.root.querySelector("#ex-error");
  el.textContent = text;
  el.hidden = !text;
}

/** Random cards that aren't on the board yet. */
function deal(kind) {
  const $ = (id) => state.root.querySelector(id);
  const cards = splitCards($("#ex-board").value.replace(/\s+/g, ""));
  const deck = [];
  for (const r of RANKS) for (const s of SUITS) if (!cards.includes(r + s)) deck.push(r + s);
  const pick = () => deck.splice(Math.floor(Math.random() * deck.length), 1)[0];
  let next = cards;
  if (kind === "flop") {
    deck.push(...cards);
    next = [pick(), pick(), pick()];
  } else if (kind === "turn") next = cards.length >= 3 ? [...cards.slice(0, 3), pick()] : cards;
  else if (kind === "river") next = cards.length >= 4 ? [...cards.slice(0, 4), pick()] : cards.length === 3 ? [...cards, pick(), pick()] : cards;
  else next = cards.length > 3 ? cards.slice(0, -1) : cards;
  $("#ex-board").value = next.join("");
  run();
}

function run(board) {
  const $ = (id) => state.root.querySelector(id);
  if (board) $("#ex-board").value = board;
  const text = $("#ex-board").value.replace(/\s+/g, "");
  error("");
  const A = parseRange($("#ex-a").value);
  const B = parseRange($("#ex-b").value);
  for (const [w, name] of [[A, $("#ex-a-label").textContent], [B, $("#ex-b-label").textContent]]) {
    if (![...w.keys()].every((c) => CLASSES.includes(c))) {
      error(`${name}'s range has hands that aren't hand classes like AKs or 76o.`);
      return;
    }
  }
  let result;
  try {
    result = X.explore(A, B, text);
  } catch (e) {
    error(e.message);
    return;
  }
  const same = state.inputs && state.inputs.a === $("#ex-a").value && state.inputs.b === $("#ex-b").value;
  if (!same) {
    state.inputs = { a: $("#ex-a").value, b: $("#ex-b").value, A, B };
    state.survey = null;
  }
  state.result = result;
  $("#ex-board").value = result.board;
  savePrefs();
  render();
}

// ---- Drawing ------------------------------------------------------------------------------

/** "BB" and "BTN", or the names typed. */
function who() {
  const $ = (id) => state.root.querySelector(id);
  return [$("#ex-a-label").textContent, $("#ex-b-label").textContent];
}

function render() {
  const r = state.result;
  const [na, nb] = who();
  const out = state.root.querySelector("#ex-out");
  const n = splitCards(r.board).length;
  const street = n === 3 ? "flop" : n === 4 ? "turn" : "river";
  out.innerHTML = `
    <section class="panel ex-summary">
      <div class="ex-board">${cardsHtml(r.board, "big")}</div>
      <p>${esc(textureText(r.board).replace(/[{}]/g, ""))}</p>
      ${equityBar(r, na, nb)}
      <p>${summaryText(r, na, nb, street)}</p>
    </section>
    <section class="panel ex-dist">
      <h3>Equity distribution</h3>
      <p class="hint">Each range's hands from best to worst, with the equity each has against the other range. A line that's higher on the left has more strong hands; higher on the right, fewer weak ones.</p>
      ${distChart(r, na, nb)}
      ${bucketTable(r, na, nb)}
    </section>
    <section class="panel ex-types">
      <h3>Hand types on the ${street}</h3>
      ${typeTable(r, na, nb)}
    </section>
    ${r.next ? `<section class="panel ex-next"><h3>${n === 3 ? "Turn" : "River"} cards</h3>${nextCards(r, na, nb, n === 3 ? "turn" : "river")}</section>` : ""}
    <section class="panel ex-grids">
      <h3>Equity by hand</h3>
      <p class="hint">Darker blue is more equity, darker orange less, against the other range. The bar shows how many of a hand's combos are in the range on this board. Click a hand for its combos.</p>
      <div class="ex-gridpair">
        <div><h4><span class="ex-dot ex-a"></span>${esc(na)}</h4><div class="ex-grid" data-side="a"></div></div>
        <div><h4><span class="ex-dot ex-b"></span>${esc(nb)}</h4><div class="ex-grid" data-side="b"></div></div>
      </div>
      <div id="ex-cls"></div>
    </section>
    <section class="panel ex-survey">
      <h3>Flop textures</h3>
      <div id="ex-survey-body">${surveyHtml(na, nb)}</div>
    </section>`;
  out.querySelectorAll(".ex-grid").forEach((el) => drawGrid(el, el.dataset.side));
  renderClass();
}

function equityBar(r, na, nb) {
  const a = r.a.equity;
  return `<div class="ex-eqbar" role="img" aria-label="${esc(na)} ${pct(a, 1)}, ${esc(nb)} ${pct(1 - a, 1)}">
      <span class="ex-a" style="width:${a * 100}%">${esc(na)} ${pct(a, 1)}</span><span class="ex-b" style="width:${(1 - a) * 100}%">${esc(nb)} ${pct(1 - a, 1)}</span>
    </div>`;
}

function summaryText(r, na, nb, street) {
  const out = [];
  const a = r.a.equity;
  const lead = Math.abs(a - 0.5) < 0.02 ? `The ranges are close to even on this ${street}` : `${esc(a > 0.5 ? na : nb)} has the range advantage, with ${pct(Math.max(a, 1 - a), 1)} equity`;
  out.push(`${lead}.`);
  const nutsA = r.a.buckets.nuts;
  const nutsB = r.b.buckets.nuts;
  const diff = nutsA - nutsB;
  if (Math.abs(diff) < 0.02) out.push(`Neither has the nut advantage: ${pct(nutsA)} of ${esc(na)}'s range and ${pct(nutsB)} of ${esc(nb)}'s has 80% or more equity.`);
  else {
    const [hi, lo, nh, nl] = diff > 0 ? [nutsA, nutsB, na, nb] : [nutsB, nutsA, nb, na];
    out.push(`${esc(nh)} has the nut advantage: ${pct(hi)} of its range has 80% or more equity, against ${pct(lo)} of ${esc(nl)}'s.`);
  }
  const strongA = r.a.groups.nuts;
  const strongB = r.b.groups.nuts;
  if (strongA + strongB > 0.01) out.push(`Two pair or better: ${pct(strongA)} of ${esc(na)}'s range, ${pct(strongB)} of ${esc(nb)}'s.`);
  return out.join(" ");
}

function distChart(r, na, nb) {
  const W = 560;
  const H = 260;
  const pad = { l: 40, r: 12, t: 10, b: 30 };
  const w = W - pad.l - pad.r;
  const h = H - pad.t - pad.b;
  const x = (v) => pad.l + v * w;
  const y = (v) => pad.t + (1 - v) * h;
  const svg = [`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Equity distributions of ${esc(na)} and ${esc(nb)}">`];
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    svg.push(`<line class="ex-gridline" x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"/>`);
    svg.push(`<text class="ex-tick" x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end">${t * 100}%</text>`);
    svg.push(`<text class="ex-tick" x="${x(t)}" y="${H - 10}" text-anchor="middle">${t * 100}%</text>`);
  }
  for (const [side, cls] of [[r.a, "ex-a"], [r.b, "ex-b"]]) {
    const pts = X.distribution(side.hands, 121);
    svg.push(`<path class="ex-line ${cls}" d="M${pts.map(([px, py]) => `${x(px).toFixed(1)},${y(py).toFixed(1)}`).join(" L")}"/>`);
  }
  svg.push(`</svg>`);
  return `<figure class="ex-chart">${svg.join("")}
    <figcaption><span><span class="ex-dot ex-a"></span>${esc(na)}</span><span><span class="ex-dot ex-b"></span>${esc(nb)}</span><span class="meta">Across: share of the range, best hands first. Up: equity.</span></figcaption></figure>`;
}

function bucketTable(r, na, nb) {
  return `<table class="combos ex-buckets">
    <thead><tr><th>Equity</th><th>${esc(na)}</th><th>${esc(nb)}</th></tr></thead>
    <tbody>${X.BUCKETS.map((b) => `<tr><td>${b.name}</td><td>${barCell(r.a.buckets[b.id], "ex-a")}</td><td>${barCell(r.b.buckets[b.id], "ex-b")}</td></tr>`).join("")}</tbody>
  </table>`;
}

function barCell(v, cls) {
  return `<span class="ex-bar"><i class="${cls}" style="width:${Math.min(1, v) * 100}%"></i></span>${pct(v)}`;
}

function typeTable(r, na, nb) {
  const rows = CATEGORIES.filter((c) => r.a.cats[c.id].share > 0.0005 || r.b.cats[c.id].share > 0.0005);
  return `<table class="combos ex-typetable">
    <thead><tr><th>Hand type</th><th>${esc(na)}</th><th>${esc(nb)}</th></tr></thead>
    <tbody>${rows.map((c) => {
      const a = r.a.cats[c.id];
      const b = r.b.cats[c.id];
      return `<tr title="${esc(c.hint)}"><td>${esc(c.name)}</td>
        <td>${barCell(a.share, "ex-a")}<small>${a.eq == null ? "" : `${pct(a.eq)} equity`}</small></td>
        <td>${barCell(b.share, "ex-b")}<small>${b.eq == null ? "" : `${pct(b.eq)} equity`}</small></td></tr>`;
    }).join("")}</tbody>
  </table>`;
}

/** Diverging color for a change or an equity around a middle: blue above, orange below. */
function heat(v, scale) {
  const t = Math.max(-1, Math.min(1, v / scale));
  const share = Math.round(Math.abs(t) * 85 + 10);
  return `color-mix(in srgb, var(${t >= 0 ? "--less" : "--more"}) ${share}%, var(--panel))`;
}

function nextCards(r, na, nb, word) {
  const by = new Map(r.next.map((c) => [c.card, c]));
  const scale = Math.max(0.04, ...r.next.map((c) => Math.abs(c.change)));
  const head = `<tr><th></th>${[...RANKS].map((k) => `<th>${k === "T" ? "10" : k}</th>`).join("")}</tr>`;
  const rows = [...SUITS].map((s) => `<tr><th class="suit-${s}">${{ s: "♠", h: "♥", d: "♦", c: "♣" }[s]}</th>${[...RANKS].map((k) => {
    const c = by.get(k + s);
    if (!c) return `<td class="ex-dead"></td>`;
    return `<td style="background:${heat(c.change, scale)}" title="${k + s}: ${esc(na)} ${pct(c.eq, 1)} (${signed(c.change)})" data-card="${k + s}">${signed(c.change, 0)}</td>`;
  }).join("")}</tr>`).join("");
  const sorted = [...r.next].sort((x, y) => y.change - x.change);
  const list = (items) => items.map((c) => `${cardsHtml(c.card, "tiny")} ${signed(c.change)}`).join(" ");
  // The ranks that help each side most, on average over their suits.
  const ranks = [...RANKS].map((k) => {
    const cs = r.next.filter((c) => c.card[0] === k);
    return cs.length ? { k, change: cs.reduce((t, c) => t + c.change, 0) / cs.length } : null;
  }).filter(Boolean).sort((x, y) => y.change - x.change);
  const name = (k) => ({ A: "aces", K: "kings", Q: "queens", J: "jacks", T: "tens", 9: "nines", 8: "eights", 7: "sevens", 6: "sixes", 5: "fives", 4: "fours", 3: "threes", 2: "twos" })[k];
  const good = ranks.filter((x) => x.change > 0.01).slice(0, 3);
  const bad = ranks.filter((x) => x.change < -0.01).slice(-3).reverse();
  return `<p class="hint">${esc(na)}'s equity on each ${word} card, in points against ${pct(r.a.equity, 1)} now. Blue helps ${esc(na)}, orange helps ${esc(nb)}. Click a card to deal it.</p>
    <div class="ex-cardtable-wrap"><table class="ex-cardtable"><thead>${head}</thead><tbody>${rows}</tbody></table></div>
    <p>${good.length ? `${esc(na)} likes ${good.map((x) => `${name(x.k)} (${signed(x.change)})`).join(", ")}.` : `No ${word} card helps ${esc(na)} much.`}
      ${bad.length ? `${esc(nb)} likes ${bad.map((x) => `${name(x.k)} (${signed(-x.change)})`).join(", ")}.` : `No ${word} card helps ${esc(nb)} much.`}</p>
    <p class="meta">Best for ${esc(na)}: ${list(sorted.slice(0, 4))} · best for ${esc(nb)}: ${list(sorted.slice(-4).reverse())}</p>`;
}

function drawGrid(el, side) {
  const r = state.result;
  const res = r[side];
  const weights = side === "a" ? state.inputs.A : state.inputs.B;
  renderGrid(el, {
    selected: state.cls,
    cell: (cls) => {
      const c = res.classes.get(cls);
      if (!c) return null;
      const live = X.classWeight(weights, cls, r.board);
      const full = COMBOS[CLASSES.indexOf(cls)];
      return { fill: live / full, segments: [{ color: heat(c.eq - 0.5, 0.5), frac: 1 }], label: `${Math.round(c.eq * 100)}` };
    },
    onClick: (cls) => {
      state.cls = state.cls === cls ? null : cls;
      state.root.querySelectorAll(".ex-grid").forEach((g) => drawGrid(g, g.dataset.side));
      renderClass();
    },
  });
}

function renderClass() {
  const el = state.root.querySelector("#ex-cls");
  if (!el) return;
  const cls = state.cls;
  if (!cls) {
    el.innerHTML = "";
    return;
  }
  const [na, nb] = who();
  const r = state.result;
  const rows = [];
  for (const [side, name] of [["a", na], ["b", nb]]) {
    for (const h of r[side].hands.filter((x) => x.cls === cls)) rows.push(`<tr><td>${esc(name)}</td><td>${cardsHtml(h.combo, "tiny")}</td><td>${pct(h.eq, 1)}</td></tr>`);
  }
  el.innerHTML = `<h4>${cls}</h4>${rows.length ? `<table class="combos"><thead><tr><th>Range</th><th>Combo</th><th>Equity</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : `<p class="meta">Neither range has ${cls} on this board.</p>`}`;
}

function surveyHtml(na, nb) {
  const s = state.survey;
  if (!s) {
    return `<p class="hint">How these two ranges do on different kinds of flops: ${esc(na)}'s equity and each range's share of strong hands, over 150 random flops (about 10 seconds).</p>
      <button class="secondary" id="ex-survey-run">Compare flop textures</button>`;
  }
  if (s.running) return `<p class="meta">Comparing flops… ${s.done} of ${s.total}</p>`;
  const order = TEXTURES.map((t) => t.id);
  const rows = [...s.rows].sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));
  return `<p class="hint">${esc(na)}'s equity, and each range's share of two pair or better and of top pair or better, by flop texture over ${s.total} random flops (each with 40 random runouts, so equities are within about a point). Click a flop to see it.</p>
    <div class="ex-cardtable-wrap"><table class="combos ex-surveytable">
      <thead><tr><th>Texture</th><th>Flops</th><th>${esc(na)} equity</th><th>Two pair+<small>${esc(na)} · ${esc(nb)}</small></th><th>Top pair+<small>${esc(na)} · ${esc(nb)}</small></th><th>Examples</th></tr></thead>
      <tbody>${rows.map((x) => {
        const t = TEXTURES.find((tt) => tt.id === x.id);
        return `<tr title="${esc(t?.hint || "")}"><td>${esc(t?.name || x.id)}</td><td>${pct(x.share)}</td>
          <td style="background:${heat(x.eq - s.overall, 0.06)}">${pct(x.eq, 1)}</td>
          <td>${pct(x.a.nuts)} · ${pct(x.b.nuts)}</td><td>${pct(x.a.top)} · ${pct(x.b.top)}</td>
          <td>${x.examples.map((f) => `<button class="linkish" data-flop="${f}">${cardsHtml(f, "tiny")}</button>`).join(" ")}</td></tr>`;
      }).join("")}</tbody>
    </table></div>
    <p class="meta">Over all ${s.total} flops, ${esc(na)} has ${pct(s.overall, 1)} equity.</p>`;
}

async function runSurvey() {
  const [na, nb] = who();
  const inputs = state.inputs;
  state.survey = { running: true, done: 0, total: 150 };
  const body = () => state.root.querySelector("#ex-survey-body");
  body().innerHTML = surveyHtml(na, nb);
  const rows = await X.textureSurvey(inputs.A, inputs.B, textureOf, {
    flops: 150,
    onProgress: (done, total) => {
      if (state.inputs !== inputs) return;
      state.survey.done = done;
      const el = body()?.querySelector(".meta");
      if (el) el.textContent = `Comparing flops… ${done} of ${total}`;
    },
  });
  if (state.inputs !== inputs) return; // the ranges changed meanwhile
  const total = rows.reduce((t, x) => t + x.flops, 0);
  const overall = rows.reduce((t, x) => t + x.eq * x.flops, 0) / (total || 1);
  state.survey = { rows, total, overall };
  const el = body();
  if (el) el.innerHTML = surveyHtml(na, nb);
}

function onOutClick(e) {
  const t = e.target.closest("button, td[data-card]");
  if (!t) return;
  if (t.id === "ex-survey-run") return runSurvey();
  if (t.dataset.flop) return run(t.dataset.flop);
  if (t.dataset.card) return run(state.result.board + t.dataset.card);
}
