// Study view: the solution library, browsed like a solver's strategy browser. Pick a spot and
// any flop. A solved flop opens at once, in the suits you typed; one that isn't solved yet shows
// the closest flop that is, with a button to solve the exact one. Every flop line that reaches
// the turn has a report of every turn card, and with pt-server running, a turn card opens the
// turn and the river hand by hand (solved in a moment from the ranges the flop line leaves).

import { cardsHtml, RANKS } from "./cards.js";
import { loadIndex, loadSolution, findFlop, nodeHands, rangeFrequencies, actionText, actionColor, actionLabel } from "./data.js";
import { parseFlop, renameSuits, invertMap, sortFlop, shuffleSuits, flopShares } from "./flops.js";
import { renderNodeView, modeTabsHtml, wireModeTabs } from "./nodeview.js";
import { renderSimple } from "./simplifyview.js";
import { turnSpot, solveSubgame, subgameNode } from "./subgame.js";
import { depthPicker } from "./spotlist.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
const cardKey = (c) => RANKS.indexOf(c[0]) * 4 + "shdc".indexOf(c[1]);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const NO_SERVER = `
  <h3>Play the turn hand by hand</h3>
  <p>The library has every flop decision and the report of every turn card. To see each hand's
  strategy on a turn card, and the river after it, the app solves that turn on your computer in
  a moment. Start the solver server from the repo:</p>
  <pre><code>cd solver
cargo run --release --bin pt-server</code></pre>
  <p>and open the app from <a href="http://127.0.0.1:8080">http://127.0.0.1:8080</a>.</p>`;

const state = {
  index: null,
  spot: null,
  asked: null, // the flop asked for, cards sorted
  found: null, // where that flop is in the spot's library (findFlop)
  flop: null, // the flop shown: the one asked for, or the closest solved one in its suits
  sol: null,
  node: null, // the flop decision shown, or the one whose action went to the turn
  turn: null, // {action, report}: the turn after `node`'s action
  sub: null, // {spot, board, card, key, path: [{step, label}], node}: a turn solve on pt-server
  seq: 0, // counts navigations, so a slow answer can't replace a later one
  onOpenSolver: null,
};
const view = { mode: "strategy", focus: null, pinned: false, level: null, type: null };
const cardSort = { key: "card", dir: 1 };

/**
 * @param onOpenSolver(spot, board)  opens a spot in the Postflop solver and solves it there
 */
export async function initStudy(root, { onOpenSolver } = {}) {
  state.onOpenSolver = onOpenSolver || null;
  root.innerHTML = `
    <div class="study">
      <aside class="panel controls">
        <label>Stacks <select id="st-depth"></select></label>
        <label>Spot <select id="st-spot"></select></label>
        <div class="flopinput">
          <label>Flop <input id="st-flop" list="st-flops" placeholder="Kh8d3c" autocomplete="off" spellcheck="false"></label>
          <button id="st-random" title="A random solved flop, as often as the flops it stands for come up, in random suits">Random</button>
        </div>
        <datalist id="st-flops"></datalist>
        <div id="st-found"></div>
        <div id="st-board" class="board"></div>
        <div id="st-meta" class="meta"></div>
        <nav id="st-path" class="path"></nav>
        <div id="st-who" class="who"></div>
        <div id="st-freq" class="freqbar"></div>
        <div id="st-actions" class="actions"></div>
      </aside>
      <section class="panel">
        ${modeTabsHtml("st-mode", { simple: true })}
        <div id="st-grid"></div>
        <div id="st-report"></div>
        <p id="st-range" class="meta"></p>
        <div id="st-simple"></div>
      </section>
      <aside class="panel detail" id="st-detail"></aside>
    </div>`;

  const index = await loadIndex();
  state.index = index;
  const spots = index.spots.filter((s) => s.flops.length);
  if (!spots.length) {
    root.querySelector(".study").innerHTML = `<p class="panel">No solved flops yet. Run <code>python3 scripts/build_library.py</code>.</p>`;
    return;
  }
  state.picker = depthPicker(root.querySelector("#st-depth"), root.querySelector("#st-spot"), spots,
    (id) => selectSpot(root, id, state.asked));
  const input = root.querySelector("#st-flop");
  input.onchange = () => askFlop(root, input.value);
  // Picking a solved flop from the list opens it straight away.
  input.oninput = () => {
    const cards = parseFlop(input.value);
    if (cards && state.spot.solved.has(input.value)) askFlop(root, input.value);
  };
  root.querySelector("#st-random").onclick = () => askFlop(root, randomSolvedFlop(state.spot));
  wireModeTabs(root.querySelector("#st-mode"), view, () => redraw(root));
  await selectSpot(root, root.querySelector("#st-spot").value || spots[0].id);
}

/**
 * Opens a spot, flop and flop decision, used by the Drill's, Reports' and Simplify's links.
 * The flop can be in any suits. `mode` picks the tab above the grid, e.g. "simple".
 */
export async function openInStudy(root, spotId, flop, path, cls, mode) {
  if (!state.index) return;
  if (mode) {
    view.mode = mode;
    root.querySelectorAll("#st-mode button").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  }
  if (!state.index.spots.some((s) => s.id === spotId && s.flops.length)) return;
  if (!(await selectSpot(root, spotId, flop))) return;
  const node = state.sol.byPath.get(path.join(" / "));
  if (node) {
    view.focus = cls || null;
    view.pinned = !!cls;
    showNode(root, node);
  }
}

/** A solved flop of the spot, each as often as the flops closest to it come up, in random suits. */
const shareCache = new Map();
function randomSolvedFlop(spot) {
  const key = `${spot.id}|${spot.flops.length}`;
  if (!shareCache.has(key)) shareCache.set(key, flopShares(spot.flops.map((f) => f.flop), state.index.flops || []));
  const shares = shareCache.get(key);
  let r = Math.random();
  const pick = spot.flops.find((f) => (r -= shares.get(f.flop) || 0) <= 0) || spot.flops[spot.flops.length - 1];
  return shuffleSuits(pick.flop);
}

async function selectSpot(root, spotId, flop) {
  state.spot = state.index.spots.find((s) => s.id === spotId);
  state.picker?.setSpot(spotId);
  root.querySelector("#st-flops").innerHTML = state.spot.flops.map((f) => `<option value="${f.flop}">`).join("");
  return askFlop(root, flop || state.spot.flops[0].flop, { force: true });
}

/** Shows a flop typed in any suits: the solve of it, or of the closest solved flop. */
async function askFlop(root, text, { force = false } = {}) {
  const note = root.querySelector("#st-found");
  const cards = parseFlop(text);
  if (!cards) {
    note.innerHTML = `<p class="error">${esc(text)} isn't a flop. Type three cards like Kh8d3c.</p>`;
    return false;
  }
  const asked = sortFlop(cards.join(""));
  root.querySelector("#st-flop").value = asked;
  if (!force && asked === state.asked) return true;
  const found = findFlop(state.spot, asked);
  const flop = found.solved ? asked : sortFlop(renameSuits(found.nearest, invertMap(found.map)));
  const seq = ++state.seq;
  let sol;
  try {
    sol = await loadSolution(state.spot.id, flop);
  } catch (e) {
    if (seq === state.seq) note.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    return false;
  }
  if (seq !== state.seq) return false;
  Object.assign(state, { asked, found, flop, sol });
  renderFound(root);
  root.querySelector("#st-meta").textContent =
    `${state.spot.description} Accuracy ${sol.exploitability_pct}% of the pot. ${state.spot.flops.length} of 1,755 flops solved for this spot.`;
  view.focus = null;
  view.pinned = false;
  showNode(root, sol.root);
  return true;
}

function renderFound(root) {
  const { found, asked, flop, spot } = state;
  const el = root.querySelector("#st-found");
  if (found.solved) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="nearest">
    <p>${cardsHtml(asked, "tiny")} isn't solved for this spot yet. This is the closest flop that is, ${cardsHtml(flop, "tiny")}.</p>
    ${state.onOpenSolver ? `<button id="st-exact" title="Solve ${esc(asked)} in the Postflop solver (needs pt-server)">Solve ${esc(asked)} exactly</button>` : ""}
  </div>`;
  el.querySelector("#st-exact")?.addEventListener("click", () => state.onOpenSolver(spot, asked));
}

const name = (p) => (p === "oop" ? state.spot.oop : state.spot.ip);

function setBoard(root, board) {
  root.querySelector("#st-board").innerHTML = cardsHtml(board, "big");
}

/** The middle panel shows a hand grid (decisions) or a card report (the turn, the river). */
function showPanel(root, kind) {
  root.querySelector("#st-mode").hidden = kind !== "grid";
  root.querySelector("#st-grid").hidden = kind !== "grid";
  root.querySelector("#st-report").hidden = kind !== "report";
  if (kind !== "grid") root.querySelector("#st-simple").innerHTML = "";
  if (kind !== "report") root.querySelector("#st-report").innerHTML = "";
}

function redraw(root) {
  if (state.sub) showSub(root);
  else if (state.turn) showTurn(root, state.node, state.turn.action);
  else showNode(root, state.node);
}

// ---- Breadcrumb ------------------------------------------------------------------------------

function renderPath(root) {
  const { node, sol, turn, sub } = state;
  const path = turn ? [...node.path, node.labels[turn.action]] : node.path;
  const crumbs = [`<a data-depth="0">Flop</a>`];
  path.forEach((label, i) => {
    const actor = sol.byPath.get(path.slice(0, i).join(" / "));
    crumbs.push(`<a data-depth="${i + 1}">${esc(name(actor.player))} ${esc(label)}</a>`);
  });
  if (turn && !sub) crumbs.push(`<span>Turn</span>`);
  if (sub) {
    crumbs.push(`<a data-sub="0">Turn ${cardsHtml(sub.card, "tiny")}</a>`);
    sub.path.forEach((p, i) => crumbs.push(`<a data-sub="${i + 1}">${p.html || esc(p.label)}</a>`));
  }
  const el = root.querySelector("#st-path");
  el.innerHTML = crumbs.join(" › ");
  el.onclick = (e) => {
    const a = e.target.closest("a");
    if (!a) return;
    if (a.dataset.sub !== undefined) {
      subGo(root, sub.path.slice(0, +a.dataset.sub));
      return;
    }
    const d = +a.dataset.depth;
    const at = sol.byPath.get(path.slice(0, d).join(" / "));
    if (at) showNode(root, at);
    else if (turn && d === path.length) showTurn(root, node, turn.action); // the action that went to the turn
  };
}

// ---- Flop decisions (the library) ----------------------------------------------------------

function showNode(root, node) {
  if (node !== state.node || state.turn) view.level = null;
  state.seq++;
  state.node = node;
  state.turn = null;
  state.sub = null;
  setBoard(root, state.flop);
  renderPath(root);

  root.querySelector("#st-who").innerHTML =
    `<b>${esc(name(node.player))}</b> to act · pot ${node.pot_bb}bb` + (node.to_call_bb ? ` · facing ${node.to_call_bb}bb` : "");
  const hands = nodeHands(node);
  const { freq, combos } = rangeFrequencies(hands, node.actions.length);
  root.querySelector("#st-freq").innerHTML = freqBar(node.actions, freq);

  const actionsEl = root.querySelector("#st-actions");
  actionsEl.innerHTML = node.actions
    .map((a, i) => {
      const next = node.children[i];
      const turn = node.turns[i];
      const title = next ? "Go to this line" : turn ? "See every turn card" : a.type === "fold" ? "The hand ends" : "All-in and called: the cards decide";
      return `<button data-i="${i}" ${next || turn ? "" : "disabled"} title="${title}">
        <i style="background:${actionColor(a, node.actions)}"></i>${actionText(a)}${turn ? ` <small class="toturn">turn ›</small>` : ""}<em>${(freq[i] * 100).toFixed(1)}%</em></button>`;
    })
    .join("") + `<p class="hint">${combos.toFixed(1)} combos weighted by reach. Buttons step into the line.</p>`;
  actionsEl.onclick = (e) => {
    const i = e.target.closest("button")?.dataset.i;
    if (i === undefined) return;
    if (node.children[i]) {
      view.focus = null;
      view.pinned = false;
      showNode(root, node.children[i]);
    } else if (node.turns[i]) {
      showTurn(root, node, +i);
    }
  };

  const line = node.path.map((label, i) => `${name(state.sol.byPath.get(node.path.slice(0, i).join(" / ")).player)} ${label}`);
  drawDecision(root, node, state.flop, `${state.spot.name} · ${state.flop} · ${[...line, `${name(node.player)} to act`].join(" › ")}`);
}

/** The hand grid (or the Simple tab) of a decision, from the library or a turn solve. */
function drawDecision(root, node, board, title) {
  showPanel(root, "grid");
  const els = { grid: root.querySelector("#st-grid"), detail: root.querySelector("#st-detail"), range: root.querySelector("#st-range") };
  const simple = root.querySelector("#st-simple");
  if (view.mode === "simple") {
    els.range.textContent = "";
    renderSimple({ ...els, simple }, node, view, { board, name, title });
    return;
  }
  simple.innerHTML = "";
  renderNodeView(els, node, view, { board, name });
}

function freqBar(actions, freq) {
  return actions.map((a, i) => `<span style="width:${freq[i] * 100}%;background:${actionColor(a, actions)}"></span>`).join("");
}

// ---- The turn report (the library) -----------------------------------------------------------

function showTurn(root, node, action) {
  state.seq++;
  state.node = node;
  state.turn = { action, report: node.turns[action] };
  state.sub = null;
  view.level = null;
  const report = state.turn.report;
  setBoard(root, state.flop);
  renderPath(root);
  root.querySelector("#st-who").innerHTML = `Turn · <b>${esc(name(report.player))}</b> acts first · pot ${report.pot_bb}bb`;
  const labels = report.actions.map(actionLabel);
  const avg = labels.map((_, i) => mean(report.cards.map((c) => freqOf(c, labels, i))));
  root.querySelector("#st-freq").innerHTML = freqBar(report.actions, avg);
  root.querySelector("#st-actions").innerHTML = `
    ${report.actions.map((a, i) => `<button disabled><i style="background:${actionColor(a, report.actions)}"></i>${actionText(a)}<em>${(avg[i] * 100).toFixed(1)}%</em></button>`).join("")}
    <p class="hint">Averages over the ${report.cards.length} turn cards. Pick a card in the table to play the turn and the river hand by hand.</p>`;

  showPanel(root, "report");
  const rows = report.cards.map((c) => ({ ...c, name: c.card, step: c.card }));
  renderCards(root, { rows, actions: report.actions, actor: report.player, street: "turn" }, (row) => openTurnCard(root, row.name));
  const eq = [0, 1].map((p) => mean(report.cards.map((c) => c.equity[p])));
  const ev = [0, 1].map((p) => mean(report.cards.map((c) => c.ev_bb[p])));
  root.querySelector("#st-range").innerHTML =
    `On an average turn: <b>${esc(state.spot.oop)}</b> equity ${pct(eq[0], 1)}, EV ${ev[0].toFixed(2)}bb · <b>${esc(state.spot.ip)}</b> equity ${pct(eq[1], 1)}, EV ${ev[1].toFixed(2)}bb.`;
  root.querySelector("#st-detail").innerHTML = `
    <h3>Every turn card</h3>
    <p class="hint">How ${esc(name(report.player))}'s whole range plays the first turn decision on each card, and how
    the card moves both players' equity and EV, from the library's solve of this flop. Sort by a column to see which
    cards favor whom. Pick a card to see every hand.</p>`;
}

function freqOf(c, labels, i) {
  if (!c.freq) return 0;
  if (!c.actions) return c.freq[i] ?? 0;
  const j = c.actions.findIndex((a) => actionLabel(a) === labels[i]);
  return j >= 0 ? c.freq[j] : 0;
}

/** A table of every card that can come next: the next player's strategy, equity and EV. */
function renderCards(root, { rows, actions, actor, street }, onPick) {
  const el = root.querySelector("#st-report");
  const labels = actions.map(actionLabel);
  const { key, dir } = cardSort;
  const value = (c) => {
    if (key === "card") return cardKey(c.name);
    if (key === "eq") return c.equity?.[0] ?? 0;
    if (key === "ev0") return c.ev_bb?.[0] ?? 0;
    if (key === "ev1") return c.ev_bb?.[1] ?? 0;
    return freqOf(c, labels, +key);
  };
  const sorted = rows.slice().sort((a, b) => (value(a) < value(b) ? -dir : value(a) > value(b) ? dir : 0));
  const arrow = (k) => (cardSort.key === String(k) ? (cardSort.dir > 0 ? " ▲" : " ▼") : "");
  const hasEv = rows.some((c) => c.ev_bb);
  el.innerHTML = `
    <h3>${actor ? `${esc(name(actor))}'s strategy on each ${street} card` : `${street} cards`}</h3>
    <div class="scroll"><table class="report">
      <thead><tr>
        <th data-sort="card">Card${arrow("card")}</th><th>Strategy</th>
        ${actions.map((a, i) => `<th data-sort="${i}"><i style="background:${actionColor(a, actions)}"></i>${actionText(a)}${arrow(i)}</th>`).join("")}
        <th data-sort="eq">${esc(state.spot.oop)} equity${arrow("eq")}</th>
        ${hasEv ? `<th data-sort="ev0">${esc(state.spot.oop)} EV${arrow("ev0")}</th><th data-sort="ev1">${esc(state.spot.ip)} EV${arrow("ev1")}</th>` : ""}
      </tr></thead>
      <tbody>${sorted.map((c) => `<tr data-name="${c.name}">
        <td>${cardsHtml(c.name, "tiny")}</td>
        <td>${c.freq ? `<div class="freqbar">${actions.map((a, i) => `<span style="width:${freqOf(c, labels, i) * 100}%;background:${actionColor(a, actions)}"></span>`).join("")}</div>` : "–"}</td>
        ${actions.map((_, i) => `<td>${c.freq ? pct(freqOf(c, labels, i)) : "–"}</td>`).join("")}
        <td>${c.equity ? pct(c.equity[0], 1) : "–"}</td>
        ${hasEv ? `<td>${c.ev_bb ? c.ev_bb[0].toFixed(2) : "–"}</td><td>${c.ev_bb ? c.ev_bb[1].toFixed(2) : "–"}</td>` : ""}
      </tr>`).join("")}</tbody>
    </table></div>`;
  el.querySelector("thead").onclick = (e) => {
    const k = e.target.closest("th")?.dataset.sort;
    if (k === undefined) return;
    cardSort.dir = cardSort.key === k ? -cardSort.dir : k === "card" ? 1 : -1;
    cardSort.key = k;
    renderCards(root, { rows, actions, actor, street }, onPick);
  };
  el.querySelector("tbody").onclick = (e) => {
    const tr = e.target.closest("tr");
    if (tr) onPick(rows.find((r) => r.name === tr.dataset.name));
  };
}

// ---- The turn and river, hand by hand (a solve on pt-server) ---------------------------------

async function openTurnCard(root, card) {
  const { spot, sol, node, turn } = state;
  const board = state.flop + card;
  const sub = { spot: turnSpot(spot, sol, node, turn.action, turn.report), board, card, key: null, path: [], node: null };
  const seq = ++state.seq;
  const detail = root.querySelector("#st-detail");
  detail.innerHTML = `<p class="hint">Solving the turn on ${cardsHtml(card, "tiny")}…</p>`;
  try {
    const res = await solveSubgame(sub.spot, board);
    sub.key = res.key;
    sub.solve = res;
    sub.node = await subgameNode(sub, []);
  } catch (e) {
    if (seq === state.seq) detail.innerHTML = e.message === "no-server" ? NO_SERVER : `<p class="error">${esc(e.message)}</p>`;
    return;
  }
  if (seq !== state.seq) return;
  state.sub = sub;
  view.focus = null;
  view.pinned = false;
  view.level = null;
  showSub(root);
}

async function subGo(root, path) {
  const sub = state.sub;
  const seq = ++state.seq;
  let node;
  try {
    node = await subgameNode(sub, path.map((p) => p.step));
  } catch (e) {
    if (seq === state.seq) root.querySelector("#st-detail").innerHTML = e.message === "no-server" ? NO_SERVER : `<p class="error">${esc(e.message)}</p>`;
    return;
  }
  if (seq !== state.seq) return;
  sub.path = path;
  sub.node = node;
  view.focus = null;
  view.pinned = false;
  view.level = null;
  showSub(root);
}

function showSub(root) {
  const sub = state.sub;
  const node = sub.node;
  setBoard(root, node.board);
  renderPath(root);
  const who = root.querySelector("#st-who");
  const freqEl = root.querySelector("#st-freq");
  const actionsEl = root.querySelector("#st-actions");
  const solved = sub.solve?.summary;
  const accuracy = solved ? `Solved to ${solved.exploitability_pct}% of the pot in ${sub.solve.seconds}s.` : "";
  const handoff = state.onOpenSolver
    ? ` <a href="#" id="st-handoff" title="Lock a player, compare, or drill this turn in the Postflop solver">Open this turn in the Postflop solver</a>.`
    : "";

  if (node.type === "terminal") {
    who.innerHTML = `The hand ends · pot ${node.pot_bb}bb`;
    freqEl.innerHTML = "";
    actionsEl.innerHTML = `<p class="hint">Nobody has a decision left on this line.</p>`;
    showPanel(root, "none");
    root.querySelector("#st-range").textContent = "";
    root.querySelector("#st-detail").innerHTML = "";
  } else if (node.type === "chance") {
    const first = node.cards.find((c) => c.actions);
    const actions = first?.actions || [];
    const labels = actions.map(actionLabel);
    const avg = labels.map((_, i) => mean(node.cards.filter((c) => c.freq).map((c) => freqOf(c, labels, i))));
    who.innerHTML = `River · ${first ? `<b>${esc(name(first.player))}</b> acts first · ` : ""}pot ${node.pot_bb}bb`;
    freqEl.innerHTML = freqBar(actions, avg);
    actionsEl.innerHTML = `${actions.map((a, i) => `<button disabled><i style="background:${actionColor(a, actions)}"></i>${actionText(a)}<em>${(avg[i] * 100).toFixed(1)}%</em></button>`).join("")}
      <p class="hint">Averages over the river cards. Pick a card to see every hand. ${accuracy}${handoff}</p>`;
    showPanel(root, "report");
    renderCards(root, { rows: node.cards, actions, actor: first?.player, street: "river" }, (row) =>
      subGo(root, [...sub.path, { step: row.card, label: `River ${row.name}`, html: `River ${cardsHtml(row.name, "tiny")}` }]));
    root.querySelector("#st-range").textContent = "";
    root.querySelector("#st-detail").innerHTML = `
      <h3>Every river card</h3>
      <p class="hint">How ${first ? esc(name(first.player)) : "the next player"}'s range plays the first river decision on each card.
      These come from a solve of the turn and river that starts from the ranges the flop line leaves.</p>`;
  } else {
    const hands = nodeHands(node);
    const { freq, combos } = rangeFrequencies(hands, node.actions.length);
    who.innerHTML = `<b>${esc(name(node.player))}</b> to act · pot ${node.pot_bb}bb` + (node.to_call_bb ? ` · facing ${node.to_call_bb}bb` : "");
    freqEl.innerHTML = freqBar(node.actions, freq);
    actionsEl.innerHTML = node.actions
      .map((a, i) => `<button data-i="${i}"><i style="background:${actionColor(a, node.actions)}"></i>${actionText(a)}<em>${(freq[i] * 100).toFixed(1)}%</em></button>`)
      .join("") + `<p class="hint">${combos.toFixed(1)} combos weighted by reach. ${accuracy}${handoff}</p>`;
    actionsEl.onclick = (e) => {
      const i = e.target.closest("button")?.dataset.i;
      if (i === undefined) return;
      subGo(root, [...sub.path, { step: +i, label: `${name(node.player)} ${actionLabel(node.actions[i])}` }]);
    };
    const line = sub.path.map((p) => p.label);
    drawDecision(root, node, node.board, `${state.spot.name} · ${node.board} · ${[...line, `${name(node.player)} to act`].join(" › ")}`);
  }
  root.querySelector("#st-handoff")?.addEventListener("click", (e) => {
    e.preventDefault();
    state.onOpenSolver(sub.spot, sub.board);
  });
}
