// Live tab: a phone screen for the table. Start a session, log hands between hands in a few
// taps, look a spot up (the chart's play preflop, the library's after the flop), and review the
// hands after. The rules and the hand histories are live.js; logged hands go to the Hands tab
// (graded like any import), the finished session to the Bankroll tab.

import * as L from "./live.js";
import * as B from "./bankroll.js";
import * as D from "./handdata.js";
import * as H from "./hands.js";
import * as pf from "./pfpack.js";
import { parseHands } from "./hhparse.js";
import { loadIndex, loadSolution, findFlop, nodeHands, actionText, actionColor } from "./data.js";
import { orderCombo } from "./flops.js";
import { cardsHtml, cardHtml, SUIT_SYMBOL } from "./cards.js";
import * as P from "./progress.js";
import * as TL from "./tiltrules.js";

const GRADE_CLS = ["good", "ok", "bad", "bad"];
const POTS = [["srp", "Single raised"], ["3bp", "3-bet pot"], ["4bp", "4-bet pot"]];

const state = {
  root: null,
  hooks: {},
  live: { active: null, draft: null, prefs: {} },
  tab: "log",
  setup: { seat: null, cards: [] }, // the next hand, before it starts
  pick: null, // what the card picker is for: "hero", "board", "shown:<p>", "lk-flop", "lk-cards"
  picked: [],
  saved: null, // {key, net} of the hand just saved
  rows: new Map(), // key -> graded row, for the hands of this session
  lk: { mode: "pre", seat: null, sit: null, cls: null, raiser: 3, caller: 5, pot: "srp", you: "raiser", flop: [], cards: [], out: "" },
  message: "",
  timer: null,
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const r2 = (x) => Math.round(x * 100) / 100;
const pct = (x) => `${Math.round(x * 100)}%`;

function save() {
  L.saveLive(state.live);
}

/** hooks: {onOpenHand(key), onOpenBankroll(), onDrill(spec)} */
export async function initLive(root, hooks = {}) {
  state.root = root;
  state.hooks = hooks;
  state.live = L.loadLive();
  if (state.live.draft?.log) state.tab = "log";
  root.innerHTML = `<div class="liveview"></div>`;
  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("input", onInput);
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    const el = root.querySelector("#lv-clock");
    if (el && !root.hidden && state.live.active) el.textContent = clock(state.live.active);
    const warn = root.querySelector("#lv-warn");
    if (warn && !root.hidden && state.live.active) warn.innerHTML = warningsHtml(state.live.active);
  }, 30000);
  render();
  refreshRows();
}

export function refreshLive() {
  if (!state.root) return;
  state.live = L.loadLive();
  render();
  refreshRows();
}

/** The graded rows of this session's hands (and the last one's, for review). */
async function refreshRows() {
  try {
    const rows = await D.loadRows();
    state.rows = new Map(rows.filter((r) => r.hand.site === "Live").map((r) => [r.hand.key, r]));
  } catch {
    state.rows = new Map();
  }
  if (state.tab === "review" || state.saved) render();
}

function clock(s) {
  const m = Math.round(L.sessionMinutes(s));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

const money = (x, cur, sign = false) => B.money(x, cur, { sign });

// ---- Drawing -----------------------------------------------------------------------------------

function render() {
  const root = state.root?.querySelector(".liveview");
  if (!root) return;
  const s = state.live.active;
  const active = document.activeElement?.id;
  if (!s) {
    root.innerHTML = startHtml();
  } else {
    root.innerHTML = `${sessionBar(s)}
      <div id="lv-warn" role="status">${warningsHtml(s)}</div>
      <div class="tabs lv-tabs">${[["log", "Log"], ["lookup", "Look up"], ["review", `Hands${s.hands.length ? ` (${s.hands.length})` : ""}`], ["session", "Session"]]
        .map(([id, label]) => `<button data-act="tab" data-tab="${id}" class="${state.tab === id ? "active" : ""}">${label}</button>`).join("")}</div>
      ${state.message ? `<p class="lv-msg">${esc(state.message)}</p>` : ""}
      <div class="lv-body">${state.tab === "lookup" ? lookupHtml(s) : state.tab === "review" ? reviewHtml(s) : state.tab === "session" ? sessionHtml(s) : logHtml(s)}</div>`;
  }
  if (active) root.querySelector(`#${active}`)?.focus();
}

function startHtml() {
  const p = state.live.prefs || {};
  const last = state.live.last;
  return `<div class="panel lv-start">
    <h3>Start a live session</h3>
    <p class="hint">Log hands at the table in a few taps. They go to the Hands tab, graded like any hand you import, and the session goes to your Bankroll when you cash out.</p>
    <div class="lv-row">
      <label>Stakes<input id="lv-stakes" value="${esc(p.stakes || "1/2")}" placeholder="1/2" autocomplete="off"></label>
      <label>Buy-in<input id="lv-buyin" type="number" inputmode="decimal" min="0" value="${esc(p.buyin || 200)}"></label>
    </div>
    <div class="lv-row">
      <label>Players<select id="lv-seats">${[10, 9, 8, 7, 6, 5, 4, 3, 2].map((n) => `<option ${n === (p.seats || 9) ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      <label>Straddle<input id="lv-straddle" type="number" inputmode="decimal" min="0" value="${esc(p.straddle || 0)}" title="0 for none"></label>
    </div>
    <label>Rake<select id="lv-rake">${L.RAKES.map(([id, label]) => `<option value="${id}" ${id === (p.rake || "10-5") ? "selected" : ""}>${label}</option>`).join("")}</select></label>
    <label>Where<input id="lv-venue" value="${esc(p.venue || "")}" placeholder="Card room" autocomplete="off"></label>
    <p class="error" id="lv-err">${esc(state.message)}</p>
    <button class="primary" data-act="start">Start session</button>
    </div>
    ${last ? `<div class="panel"><h3>Last session <small>${esc(new Date(last.t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }))} · ${esc(L.gameText(last))}</small></h3>
      ${handListHtml(last)}${last.hands.length ? `<div class="lv-btns"><button class="secondary" data-act="export" data-which="last">Send hands to your computer</button></div>` : ""}</div>` : ""}`;
}

function sessionBar(s) {
  const net = L.sessionNet(s);
  return `<div class="lv-bar">
    <span><b>${esc(B.stakesLabel(s.sb, s.bb, s.cur))}</b>${s.straddle ? ` <small>straddle ${money(s.straddle, s.cur)}</small>` : ""}</span>
    <span><small>Time</small><b id="lv-clock">${clock(s)}</b></span>
    <span><small>Stack</small><b>${money(s.stack, s.cur)}</b></span>
    <span><small>Result</small><b class="${net > 0 ? "pos" : net < 0 ? "neg" : ""}">${money(net, s.cur, true)}</b></span>
  </div>`;
}

/**
 * Your rules from the Tilt tab: past your stop-loss or your longest session, or a big pot just
 * lost (in the last hand you logged, for 10 minutes after it), with what your hands show. Each
 * can be hidden for the rest of the session (a big loss, for that hand).
 */
function warningsHtml(s) {
  const tilt = TL.loadTilt();
  const last = s.hands.at(-1);
  let lastNet = null;
  if (last?.log && Date.now() - (last.log.t || 0) < 10 * 60000) {
    try {
      lastNet = (L.payout(last.log).net[last.log.hero] || 0) / s.bb;
    } catch {}
  }
  const quiet = s.quiet || [];
  return TL.liveWarnings(s, { rules: tilt.rules, found: tilt.found, lastNet })
    .map((w) => ({ ...w, key: w.id === "loss" ? `loss:${last.key}` : w.id }))
    .filter((w) => !quiet.includes(w.key))
    .map((w) => `<p class="lv-warning">${esc(w.text)}<button class="link" data-act="quiet" data-warn="${esc(w.key)}">Hide</button></p>`).join("");
}

// ---- Logging a hand ----------------------------------------------------------------------------

function logHtml(s) {
  const d = state.live.draft;
  const done = state.saved ? savedHtml(s) : "";
  if (!d?.log) return done + setupHtml(s);
  return handHtml(s, d);
}

function setupHtml(s) {
  const names = L.seatNames(s.seats);
  const seat = state.setup.seat ?? state.live.prefs.nextSeat ?? null;
  const cards = state.setup.cards;
  const canStart = seat != null && cards.length === 2;
  return `<div class="panel lv-hand">
    <h3>New hand</h3>
    <fieldset><legend>Your seat</legend><div class="lv-seats">${names.map((n, i) => `<button data-act="seat" data-p="${i}" class="${i === seat ? "active" : ""}">${n}</button>`).join("")}</div></fieldset>
    <fieldset><legend>Your cards ${cards.length ? cardsHtml(cards.join("")) : ""}</legend>${pickerHtml("hero", new Set(), cards)}</fieldset>
    <div class="lv-row">
      <label>Your stack<input id="lv-hstack" type="number" inputmode="decimal" value="${esc(state.setup.heroStack ?? s.stack)}"></label>
      <label>Others' stacks <input id="lv-ostack" type="number" inputmode="decimal" placeholder="as deep as you" value="${esc(state.setup.othersStack ?? "")}"></label>
    </div>
    <button class="primary" data-act="begin" ${canStart ? "" : "disabled"}>Log the action</button>
    <p class="hint">Only the hands worth a look: a big pot, a tough spot, a read. The button moves one seat after each hand you log.</p>
  </div>`;
}

function savedHtml(s) {
  const { key, net } = state.saved;
  const row = state.rows.get(key);
  const decs = row ? row.pre.decisions.filter((d) => d.graded) : [];
  const grade = decs.length
    ? decs.map((d) => `<div class="lv-grade"><span class="hd-chip ${GRADE_CLS[d.g]}">${P.GRADES[d.g]}</span> ${esc(d.spot)}: you ${esc(d.labels[d.chosen].toLowerCase())}.
        <span class="meta">The chart: ${d.labels.map((l, i) => (d.freq[i] >= 0.005 ? `${esc(l.toLowerCase())} ${pct(d.freq[i])}` : "")).filter(Boolean).join(", ")}${d.loss > 0.005 ? `; ${d.loss.toFixed(2)}bb lost` : ""}.</span></div>`).join("")
    : row ? `<p class="meta">${esc(row.pre.reason || "No preflop decision to grade in this hand.")}</p>` : `<p class="meta">Grading…</p>`;
  const note = decs.length ? `<p class="meta">The chart's sizes are in big blinds; your sizes are graded as its nearest.</p>` : "";
  return `<div class="panel lv-saved"><h3>Hand saved <small>${money(net, s.cur, true)}</small></h3>${grade}${note}
    <div class="lv-btns"><button class="secondary" data-act="open" data-key="${esc(key)}">Open in Hands</button>${row?.sum?.flop ? `<button class="secondary" data-act="lookup-hand" data-key="${esc(key)}">Look up the flop</button>` : ""}<button class="link" data-act="dismiss">Hide</button></div></div>`;
}

function handHtml(s, d) {
  const log = d.log;
  let st;
  try {
    st = L.replay(log);
  } catch (e) {
    return `<div class="panel"><p class="error">${esc(e.message)}</p><button class="secondary" data-act="undo">Undo</button> <button class="link" data-act="cancel">Throw the hand away</button></div>`;
  }
  const head = `<div class="lv-head">
    <span>${cardsHtml(log.cards)} <b>${esc(st.names[log.hero])}</b>${d.key ? ` <small class="meta">editing</small>` : ""}</span>
    <span><small>Pot</small> <b>${money(st.pot, log.cur)}</b></span>
    ${log.board.length ? `<span class="lv-board">${log.board.map((c) => cardHtml(c)).join("")}</span>` : ""}
  </div>
  <p class="lv-line">${esc(L.lineSummary(log, st)) || `<span class='meta'>${st.over ? "Everyone folds." : "Blinds are in."}</span>`}</p>`;
  let body;
  if (st.needBoard > 0 && !(st.over && log.result)) body = boardHtml(log, st);
  else if (st.toAct !== null) body = actHtml(log, st);
  else body = finishHtml(s, log, st);
  return `<div class="panel lv-hand">${head}${body}
    <div class="lv-btns lv-foot"><button class="secondary" data-act="undo" ${log.actions.length || log.board.length || log.result ? "" : "disabled"}>Undo</button><button class="link" data-act="cancel">${d.key ? "Stop editing" : "Throw the hand away"}</button></div></div>`;
}

function boardHtml(log, st) {
  const what = log.board.length < 3 ? "flop" : log.board.length < 4 ? "turn" : "river";
  const want = log.board.length < 3 ? 3 - log.board.length : 1;
  const skip = st.over && st.showdown && log.board.length === 0;
  return `<fieldset><legend>${st.over ? "The runout: " : ""}deal the ${what}${want > 1 ? ` (${want} cards)` : ""}</legend>${pickerHtml("board", L.deadCards(log))}</fieldset>
    ${skip ? `<p class="hint">All-in before the flop and you don't remember the board? <button class="link" data-act="skip-board">Skip it and say who won</button></p>` : ""}`;
}

function actHtml(log, st) {
  const p = st.toAct;
  const pl = st.players[p];
  const opts = L.options(log, st);
  const sizes = L.sizeChoices(log, st);
  const who = p === log.hero ? "You" : esc(st.names[p]);
  const call = opts.find((o) => o.kind === "call");
  const raise = opts.find((o) => o.kind === "bet" || o.kind === "raise");
  const buttons = opts.filter((o) => o.kind !== "bet" && o.kind !== "raise").map((o) => {
    if (o.kind === "fold") return `<button class="lv-act fold" data-act="do" data-kind="fold">Fold</button>`;
    if (o.kind === "check") return `<button class="lv-act passive" data-act="do" data-kind="check">Check</button>`;
    return `<button class="lv-act passive" data-act="do" data-kind="call">Call ${money(o.amount, log.cur)}${o.allin ? " all-in" : ""}</button>`;
  }).join("");
  let shortcuts = "";
  if (st.street === 0) {
    const ahead = foldOrder(log);
    if (ahead.length > 1) shortcuts += `<div class="lv-short"><span>Folds to</span>${ahead.slice(1).map((q) => `<button data-act="foldto" data-p="${q}">${q === log.hero ? "you" : esc(st.names[q])}</button>`).join("")}</div>`;
    const rest = L.restFold(log);
    if (rest.actions.length > log.actions.length) shortcuts += `<div class="lv-short"><button data-act="restfold">The rest fold</button></div>`;
  }
  return `<p class="lv-toact"><b>${who}</b>${p === log.hero ? "" : ` <small>(${money(pl.stack, log.cur)} behind)</small>`} ${call ? `to call ${money(call.amount, log.cur)}` : "to act"}</p>
    <div class="lv-acts">${buttons}</div>
    ${raise ? `<div class="lv-sizes"><span>${raise.kind === "bet" ? "Bet" : st.street === 0 && st.bet <= (log.straddle || log.bb) + 0.001 ? "Raise to" : "Raise to"}</span>${sizes.map((z) => `<button class="lv-act agg" data-act="do" data-kind="${raise.kind}" data-to="${z.to}" title="${esc(z.hint)}">${z.allin ? `All-in ${money(z.to, log.cur)}` : `${money(z.to, log.cur)} <small>${esc(z.label)}</small>`}</button>`).join("")}
      <span class="lv-custom"><input id="lv-amount" type="number" inputmode="decimal" step="any" placeholder="${money(raise.min, log.cur)}–${money(raise.max, log.cur)}"><button class="secondary" data-act="custom" data-kind="${raise.kind}">${raise.kind === "bet" ? "Bet" : "Raise"}</button></span></div>` : ""}
    ${shortcuts}`;
}

/** Who acts next if everyone folds, in turn order, starting with whoever is to act now. */
function foldOrder(log) {
  const out = [];
  let cur = log;
  for (let i = 0; i < 12; i++) {
    const st = L.replay(cur);
    if (st.toAct === null || st.needBoard > 0 || out.includes(st.toAct)) break;
    out.push(st.toAct);
    if (st.toAct === log.hero) break;
    try {
      cur = L.act(cur, { kind: "fold" });
    } catch {
      break;
    }
  }
  return out;
}

function finishHtml(s, log, st) {
  const parts = [];
  const left = st.players.filter((pl) => !pl.folded);
  if (st.showdown) {
    const auto = L.showdownWinners(log, st);
    const rows = left.filter((pl) => pl.p !== log.hero).map((pl) => {
      const shown = log.shown[pl.p];
      const picking = state.pick === `shown:${pl.p}`;
      return `<div class="lv-shown"><span>${esc(st.names[pl.p])}</span> ${shown ? `${cardsHtml(shown)} <button class="link" data-act="unshow" data-p="${pl.p}">change</button>` : picking ? "" : `<button class="secondary" data-act="show" data-p="${pl.p}">Their cards</button>`}
        ${picking ? pickerHtml(`shown:${pl.p}`, L.deadCards(log)) : ""}</div>`;
    }).join("");
    parts.push(`<fieldset><legend>Showdown</legend>${rows}</fieldset>`);
    if (!auto || log.result) {
      const win = log.result?.winners || [];
      parts.push(`<fieldset><legend>Who won?</legend><div class="lv-seats">${left.map((pl) => `<button data-act="winner" data-p="${pl.p}" class="${win.includes(pl.p) ? "active" : ""}">${pl.p === log.hero ? "You" : esc(st.names[pl.p])}</button>`).join("")}
        <button data-act="winner" data-p="split" class="${win.length > 1 ? "active" : ""}">Split</button></div></fieldset>`);
    } else {
      parts.push(`<p class="meta">${auto.winners.includes(log.hero) ? (auto.winners.length > 1 ? "You split the pot" : "You win") : "You lose"}${auto.name ? ` with ${esc(auto.name)}` : ""}.</p>`);
    }
  }
  const r = L.ready(log);
  let result = "";
  if (r.ok) {
    const pay = L.payout(log, st);
    const net = pay.net[log.hero];
    result = `<p class="lv-result ${net > 0 ? "pos" : net < 0 ? "neg" : ""}">${net > 0 ? "You win" : net < 0 ? "You lose" : "You break even"} ${money(Math.abs(net), log.cur)} <small>(${(Math.abs(net) / log.bb).toFixed(1)}bb${pay.rake ? `, ${money(pay.rake, log.cur)} rake` : ""})</small></p>`;
  }
  // Names for the players who played, so they show up on the Opponents tab.
  const played = st.players.filter((pl) => pl.p !== log.hero && pl.voluntary);
  if (played.length) {
    parts.push(`<fieldset><legend>Names <small class="meta">for the Opponents tab, optional</small></legend><div class="lv-names">${played.map((pl) => `<label>${esc(L.seatNames(log.n)[pl.p])}<input data-name="${pl.p}" id="lv-name-${pl.p}" value="${esc(log.names?.[pl.p] || "")}" placeholder="Seat 4, cap guy…" autocomplete="off"></label>`).join("")}</div></fieldset>`);
  }
  parts.push(`<fieldset><legend>Tags</legend><div class="lv-tags">${L.TAGS.map((t) => `<button data-act="tag" data-tag="${esc(t)}" class="${log.tags?.includes(t) ? "active" : ""}">${esc(t)}</button>`).join("")}</div></fieldset>
    <label>Note<textarea id="lv-note" rows="2" placeholder="Their sizing tell, what you put them on…">${esc(log.note || "")}</textarea></label>`);
  return `${parts.join("")}${result}
    ${r.ok ? `<button class="primary" data-act="save">Save hand</button>` : `<p class="hint">${esc(r.why)}</p>`}`;
}

/** The 52 cards, four rows of suits; `dead` can't be picked, `chosen` are highlighted. */
function pickerHtml(target, dead = new Set(), chosen = []) {
  const rows = [..."shdc"].map((suit) => `<div class="lv-suit">${[..."AKQJT98765432"].map((rank) => {
    const c = rank + suit;
    const on = chosen.includes(c);
    return `<button class="suit-${suit}${on ? " on" : ""}" data-act="card" data-target="${target}" data-card="${c}" ${dead.has(c) && !on ? "disabled" : ""}>${rank === "T" ? "10" : rank}<small>${SUIT_SYMBOL[suit]}</small></button>`;
  }).join("")}</div>`).join("");
  return `<div class="lv-picker">${rows}</div>`;
}

// ---- Looking a spot up ---------------------------------------------------------------------------

function lookupHtml(s) {
  const lk = state.lk;
  return `<div class="tabs lv-mode"><button data-act="lkmode" data-mode="pre" class="${lk.mode === "pre" ? "active" : ""}">Preflop</button><button data-act="lkmode" data-mode="post" class="${lk.mode === "post" ? "active" : ""}">Flop</button></div>
    ${lk.mode === "pre" ? preLookupHtml(s) : postLookupHtml(s)}`;
}

/** Effective depth for lookups: your stack in big blinds. */
const depthOf = (s) => Math.max(10, Math.round(s.stack / s.bb));

function chartFor(s) {
  const charts = state.charts || [];
  return L.pickChart(charts, { depthBb: depthOf(s), raked: s.rake.rate > 0, straddle: s.straddle > 0 });
}

/** The situations a seat can be in on the chart: [{id, name, steps}]. */
function situations(h) {
  const out = [];
  if (h < 5) out.push({ id: "open", name: "First in", steps: [] });
  for (let x = 0; x < h; x++) out.push({ id: `vo${x}`, name: `vs ${pf.SEATS[x]} open`, steps: [[x, "raise"]] });
  if (h < 5) for (let y = h + 1; y < 6; y++) out.push({ id: `v3${y}`, name: `vs ${pf.SEATS[y]} 3-bet`, steps: [[h, "raise"], [y, "raise"]] });
  for (let x = 0; x < h; x++) out.push({ id: `v4${x}`, name: `vs ${pf.SEATS[x]} 4-bet`, steps: [[x, "raise"], [h, "raise"], [x, "raise"]] });
  return out;
}

function preLookupHtml(s) {
  if (!state.charts) {
    D.loadCharts().then((c) => {
      state.charts = c;
      render();
    });
    return `<p class="hint">Loading the charts…</p>`;
  }
  const lk = state.lk;
  const chart = chartFor(s);
  if (!chart) return `<p class="error">No preflop charts found.</p>`;
  const names = L.seatNames(s.seats);
  const seat = lk.seat ?? state.live.prefs.nextSeat ?? s.seats - 3;
  const cs = L.chartSeatOf(s.seats, seat);
  const h = cs ?? 0;
  const sits = situations(h);
  const sit = sits.find((x) => x.id === lk.sit) || sits[0];
  const pack = chart.pack;
  const history = pf.lineTo(pack, sit.steps, h);
  const at = history && pf.walk(pack, history);
  let grid = "";
  let detail = "";
  if (!at || at.node.t || at.node.cut || at.node.s !== h) {
    detail = `<p class="hint">The chart doesn't have this spot.</p>`;
  } else {
    const node = at.node;
    const toCall = at.bet - at.invested[h];
    const labels = node.a.map(([k, to]) => H.chartActionText(k, to, toCall, at.level));
    grid = `<div class="lv-grid">${pf.CLASSES.map((cls, c) => {
      const fr = pf.classFreqs(node, c);
      let acc = 0;
      const stops = [];
      fr.forEach((f, i) => {
        if (f <= 0) return;
        stops.push(`${pf.actionColor(node.a, i)} ${(acc * 100).toFixed(1)}% ${((acc + f) * 100).toFixed(1)}%`);
        acc += f;
      });
      const bg = stops.length ? `linear-gradient(to top, ${stops.join(", ")})` : "var(--cell-empty)";
      return `<button data-act="cls" data-cls="${cls}" class="${cls === lk.cls ? "on" : ""}" style="background:${bg}">${cls}</button>`;
    }).join("")}</div>
    <div class="lv-legend">${labels.map((l, i) => `<span><i style="background:${pf.actionColor(node.a, i)}"></i>${esc(l)} ${pct(pf.actionFrequencies(node, at.reach[h])[i])}</span>`).join("")}</div>`;
    if (lk.cls) {
      const c = pf.CLASS_INDEX.get(lk.cls);
      const fr = pf.classFreqs(node, c);
      const ev = pf.classEvs(node, c);
      const best = ev.reduce((b, v, i) => (v > ev[b] ? i : b), 0);
      detail = fr.every((f) => f === 0)
        ? `<p class="hint">${lk.cls} doesn't get here on the chart: it plays differently earlier.</p>`
        : `<div class="lv-answer"><h3>${lk.cls} <small>${esc(sit.name)}</small></h3>${labels.map((l, i) => `<div class="lv-freq"><span>${esc(l)}</span><span class="mini"><span style="width:${(fr[i] * 100).toFixed(0)}%;background:${pf.actionColor(node.a, i)}"></span></span><b>${pct(fr[i])}</b><small class="meta">${i === best ? "best · " : ""}${ev[i] >= 0 ? "+" : ""}${ev[i].toFixed(2)}bb</small></div>`).join("")}</div>`;
    } else detail = `<p class="hint">Tap a hand to see how often the chart plays it each way.</p>`;
  }
  return `<div class="panel">
    <fieldset><legend>Your seat</legend><div class="lv-seats">${names.map((n, i) => `<button data-act="lkseat" data-p="${i}" class="${i === seat ? "active" : ""}">${n}</button>`).join("")}</div></fieldset>
    ${cs == null ? `<p class="hint">The charts are six-handed: ${esc(names[seat])} plays from the UTG chart here. With more players behind you, play a little tighter than it.</p>` : ""}
    <fieldset><legend>Spot</legend><div class="lv-seats">${sits.map((x) => `<button data-act="sit" data-sit="${x.id}" class="${x.id === sit.id ? "active" : ""}">${esc(x.name)}</button>`).join("")}</div></fieldset>
    ${detail}${grid}
    <p class="meta">${esc(chart.name)}, the closest chart to your ${depthOf(s)}bb stack${s.straddle ? " with a straddle" : ""}.</p>
  </div>`;
}

function postLookupHtml(s) {
  const lk = state.lk;
  const seats = pf.SEATS;
  const flopDone = lk.flop.length === 3;
  const cardsDone = lk.cards.length === 2;
  const dead = new Set([...lk.flop, ...lk.cards]);
  const pickFor = !flopDone ? "lk-flop" : !cardsDone ? "lk-cards" : state.pick;
  return `<div class="panel">
    <div class="lv-row">
      <fieldset><legend>Preflop raiser</legend><div class="lv-seats">${seats.slice(0, 5).map((n, i) => `<button data-act="lkraiser" data-p="${i}" class="${i === lk.raiser ? "active" : ""}">${n}</button>`).join("")}</div></fieldset>
      <fieldset><legend>Caller</legend><div class="lv-seats">${seats.map((n, i) => (i === lk.raiser ? "" : `<button data-act="lkcaller" data-p="${i}" class="${i === lk.caller ? "active" : ""}">${n}</button>`)).join("")}</div></fieldset>
    </div>
    <div class="lv-row">
      <fieldset><legend>Pot</legend><div class="lv-seats">${POTS.map(([id, label]) => `<button data-act="lkpot" data-pot="${id}" class="${id === lk.pot ? "active" : ""}">${label}</button>`).join("")}</div></fieldset>
      <fieldset><legend>You are</legend><div class="lv-seats">${["raiser", "caller"].map((y) => `<button data-act="lkyou" data-you="${y}" class="${y === lk.you ? "active" : ""}">the ${seats[y === "raiser" ? lk.raiser : lk.caller]}</button>`).join("")}</div></fieldset>
    </div>
    <fieldset><legend>Flop ${lk.flop.map((c) => cardHtml(c)).join("")} ${lk.flop.length ? `<button class="link" data-act="lkclear" data-what="flop">change</button>` : ""}</legend>${pickFor === "lk-flop" ? pickerHtml("lk-flop", dead, lk.flop) : ""}</fieldset>
    <fieldset><legend>Your cards ${lk.cards.length ? cardsHtml(lk.cards.join("")) : ""} ${lk.cards.length ? `<button class="link" data-act="lkclear" data-what="cards">change</button>` : ""}</legend>${pickFor === "lk-cards" ? pickerHtml("lk-cards", dead, lk.cards) : ""}</fieldset>
    <div id="lv-lkout">${flopDone && cardsDone ? lk.out || `<p class="hint">Looking it up…</p>` : `<p class="hint">Pick the flop and your two cards.</p>`}</div>
  </div>`;
}

async function runPostLookup() {
  const s = state.live.active;
  const lk = state.lk;
  if (!s || lk.flop.length !== 3 || lk.cards.length !== 2) return;
  const ask = JSON.stringify([lk.raiser, lk.caller, lk.pot, lk.you, lk.flop, lk.cards]);
  lk.asked = ask;
  lk.out = "";
  render();
  let out;
  try {
    out = await postLookup(s, lk);
  } catch (e) {
    out = `<p class="error">${esc(e.message || "The lookup failed.")}</p>`;
  }
  if (lk.asked !== ask) return;
  lk.out = out;
  const el = state.root.querySelector("#lv-lkout");
  if (el) el.innerHTML = out;
}

async function postLookup(s, lk) {
  const index = (state.index ??= await loadIndex());
  const found = L.findLibrarySpot(index, { raiser: lk.raiser, caller: lk.caller, pot: lk.pot, depthBb: depthOf(s) });
  const seats = pf.SEATS;
  if (!found) return `<p class="hint">The library has no ${seats[lk.raiser]} vs ${seats[lk.caller]} ${POTS.find((p) => p[0] === lk.pot)[1].toLowerCase()} yet. Try the Library, or solve it in the Postflop solver.</p>`;
  const { spot, depth } = found;
  const flop = lk.flop.join("");
  const where = findFlop(spot, flop);
  const sol = await loadSolution(spot.id, where.solved ? flop : where.nearest);
  const heroName = seats[lk.you === "raiser" ? lk.raiser : lk.caller];
  const side = spot.oop === heroName ? "oop" : spot.ip === heroName ? "ip" : null;
  if (!side) return `<p class="hint">${heroName} isn't in ${esc(spot.name)}.</p>`;
  const combo = orderCombo(lk.cards.join(""));
  const cls = L.classOfCombo(combo);
  const nodes = heroNodes(sol, side);
  const blocks = nodes.map((node) => {
    const strat = handStrategy(node, combo, cls, where.solved);
    const facing = node.path.length ? node.path.map((label, i) => `${i % 2 === (side === "oop" ? 1 : 0) ? "they" : "you"} ${label.toLowerCase()}`).join(", ") : "";
    const title = node.path.length === 0 ? "First to act" : `After ${esc(facing)}`;
    if (!strat) return `<div class="lv-answer"><h3>${title}</h3><p class="hint">Your hand doesn't get here: the solver plays it differently before this.</p></div>`;
    const range = rangeFreq(node);
    return `<div class="lv-answer"><h3>${title}</h3>${node.actions.map((a, i) => `<div class="lv-freq"><span>${esc(actionText(a))}</span><span class="mini"><span style="width:${(strat.freq[i] * 100).toFixed(0)}%;background:${actionColor(a, node.actions)}"></span></span><b>${pct(strat.freq[i])}</b><small class="meta">all hands ${pct(range[i])}</small></div>`).join("")}
      ${strat.eq != null ? `<p class="meta">Your equity ${pct(strat.eq)} against their range here.</p>` : ""}</div>`;
  }).join("");
  const depthNote = depth !== depthOf(s) ? ` The closest solved depth to your ${depthOf(s)}bb is ${depth}bb.` : "";
  const flopNote = where.solved ? "" : ` This exact flop isn't solved: this is ${cardsHtml(where.nearest)}, the closest flop that is, for ${cls}.`;
  return `<p class="meta">${esc(spot.name)}, ${depth}bb.${depthNote}${flopNote} Amounts in big blinds.</p>${blocks || `<p class="hint">No decisions for you on this flop.</p>`}`;
}

/** The hero's first decisions on the flop: as the first to act, after a check, facing each bet. */
function heroNodes(sol, side) {
  const out = [];
  const visit = (node, depth) => {
    if (!node || out.length >= 4) return;
    if (node.player === side) {
      out.push(node);
      // Checking first and facing a bet is the next decision worth knowing.
      if (depth === 0) {
        const i = node.actions.findIndex((a) => a.type === "check");
        const after = node.children[i];
        if (after) after.children.forEach((c) => c && c.player === side && out.length < 4 && out.push(c));
      }
      return;
    }
    if (depth < 2) node.children.forEach((c) => visit(c, depth + 1));
  };
  visit(sol.root, 0);
  return out;
}

/** The hand's strategy at a node: the exact combo when the flop is solved, else its class. */
function handStrategy(node, combo, cls, exact) {
  const hands = nodeHands(node);
  const mine = exact ? hands.filter((h) => h.combo === combo) : hands.filter((h) => h.cls === cls);
  const reach = mine.reduce((t, h) => t + h.reach, 0);
  if (!(reach > 1e-6)) return null;
  const freq = node.actions.map((_, i) => mine.reduce((t, h) => t + h.strat[i] * h.reach, 0) / reach);
  const eqs = mine.filter((h) => h.eq != null);
  const eq = eqs.length ? eqs.reduce((t, h) => t + h.eq * h.reach, 0) / eqs.reduce((t, h) => t + h.reach, 0) : null;
  return { freq, eq };
}

function rangeFreq(node) {
  const hands = nodeHands(node);
  const total = hands.reduce((t, h) => t + h.reach, 0) || 1;
  return node.actions.map((_, i) => hands.reduce((t, h) => t + h.strat[i] * h.reach, 0) / total);
}

/** Fills the flop lookup from a logged hand that saw a flop heads-up. */
function lookupFromHand(key) {
  const s = state.live.active || state.live.last;
  const h = s?.hands.find((x) => x.key === key);
  if (!h) return;
  const log = h.log;
  const st = L.replay(log);
  const raises = st.lines.filter((l) => l.street === 0 && l.kind === "raise");
  const inFlop = st.players.filter((pl) => !foldedPreflop(st, pl.p));
  if (!raises.length || inFlop.length !== 2 || log.board.length < 3) {
    state.message = "The flop lookup is for heads-up raised pots.";
    return;
  }
  const raiser = raises.at(-1).p;
  const caller = inFlop.find((pl) => pl.p !== raiser)?.p;
  const cs = (p) => L.chartSeatOf(log.n, p) ?? 0;
  state.lk = {
    ...state.lk, mode: "post", raiser: cs(raiser), caller: cs(caller), pot: raises.length === 1 ? "srp" : raises.length === 2 ? "3bp" : "4bp",
    you: raiser === log.hero ? "raiser" : "caller", flop: log.board.slice(0, 3), cards: [log.cards.slice(0, 2), log.cards.slice(2, 4)], out: "",
  };
  state.tab = "lookup";
  state.message = "";
  render();
  runPostLookup();
}

function foldedPreflop(st, p) {
  return st.lines.some((l) => l.street === 0 && l.p === p && l.kind === "fold");
}

// ---- Review ------------------------------------------------------------------------------------

function reviewHtml(s) {
  return `<div class="panel"><h3>This session's hands</h3>${handListHtml(s)}
    ${s.hands.length ? `<div class="lv-btns"><button class="secondary" data-act="export" data-which="active">Send hands to your computer</button></div>
      <p class="hint">Every hand is in the Hands tab too, where you can solve its flop and drill your mistakes.</p>` : ""}</div>`;
}

function handListHtml(s) {
  if (!s.hands.length) return `<p class="hint">No hands logged yet.</p>`;
  const list = s.hands.slice().sort((a, b) => b.log.t - a.log.t);
  return `<ul class="lv-list">${list.map(({ key, log }) => {
    let st;
    let net = 0;
    try {
      st = L.replay(log);
      net = L.payout(log, st).net[log.hero];
    } catch {
      return "";
    }
    const row = state.rows.get(key);
    const decs = row ? row.pre.decisions.filter((d) => d.graded) : [];
    const worst = decs.reduce((g, d) => Math.max(g, d.g), -1);
    return `<li><div class="lv-li-top">${cardsHtml(log.cards, "tiny")} <b>${esc(st.names[log.hero])}</b>
        ${log.board.length ? `<span class="lv-board">${log.board.map((c) => cardHtml(c, "tiny")).join("")}</span>` : ""}
        <b class="${net > 0 ? "pos" : net < 0 ? "neg" : ""}">${money(net, log.cur, true)}</b>
        ${worst >= 0 ? `<span class="hd-chip ${GRADE_CLS[worst]}">${P.GRADES[worst]}</span>` : ""}</div>
      <div class="meta">${esc(new Date(log.t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))} · ${esc(L.lineSummary(log, st))}${log.tags?.length ? ` · ${esc(log.tags.join(", "))}` : ""}</div>
      ${log.note ? `<div class="lv-note">${esc(log.note)}</div>` : ""}
      <div class="lv-btns"><button class="link" data-act="open" data-key="${esc(key)}">Open in Hands</button>
        ${state.live.active === s ? `<button class="link" data-act="edit" data-key="${esc(key)}">Edit</button>` : ""}
        ${log.board.length >= 3 && state.live.active === s ? `<button class="link" data-act="lookup-hand" data-key="${esc(key)}">Look up the flop</button>` : ""}
        ${state.live.active === s ? `<button class="link" data-act="delete" data-key="${esc(key)}">Delete</button>` : ""}</div></li>`;
  }).join("")}</ul>`;
}

/** The session's hands as one hand history file: shared, downloaded or copied. */
async function exportHands(s) {
  const text = s.hands.slice().sort((a, b) => a.log.t - b.log.t).map(({ key, log }) => L.handText(log, { id: key.split("|")[1], session: s.id, venue: s.venue })).join("\n\n\n");
  const name = `live-hands-${new Date(s.t).toISOString().slice(0, 10)}.txt`;
  try {
    const file = new File([text], name, { type: "text/plain" });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      state.message = "Shared. Import the file in the Hands tab on your computer.";
      return render();
    }
  } catch (e) {
    if (e?.name === "AbortError") return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  try {
    await navigator.clipboard?.writeText(text);
    state.message = `Saved ${name} and copied the hands. Import them in the Hands tab on your computer.`;
  } catch {
    state.message = `Saved ${name}. Import it in the Hands tab on your computer.`;
  }
  render();
}

// ---- The session -------------------------------------------------------------------------------

function sessionHtml(s) {
  const est = Math.max(s.hands.length, L.handsEstimate(s));
  return `<div class="panel">
    <h3>${esc(L.gameText(s))}${s.venue ? ` <small>${esc(s.venue)}</small>` : ""}</h3>
    <p class="meta">Started ${esc(new Date(s.t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))} · bought in ${money(L.boughtIn(s), s.cur)}${s.buyins.length > 1 ? ` (${s.buyins.length} times)` : ""}${s.rake.rate ? ` · ${pct(s.rake.rate)} rake up to ${money(s.rake.cap, s.cur)}${s.rake.drop ? ` plus ${money(s.rake.drop, s.cur)}` : ""}` : ""}</p>
    <div class="lv-row">
      <label>Your stack now<input id="lv-stack" type="number" inputmode="decimal" value="${esc(s.stack)}"></label>
      <label>Rebuy or add-on<input id="lv-rebuy" type="number" inputmode="decimal" placeholder="amount"></label>
    </div>
    <div class="lv-btns"><button class="secondary" data-act="setstack">Set stack</button><button class="secondary" data-act="rebuy">Add chips</button></div>
    <p class="hint">Count your chips now and then: most hands aren't logged, so the stack is only right when you set it.</p>
  </div>
  <div class="panel">
    <h3>Cash out</h3>
    <div class="lv-row">
      <label>Cash-out<input id="lv-cashout" type="number" inputmode="decimal" value="${esc(s.stack)}"></label>
      <label>Hands played<input id="lv-hands" type="number" inputmode="numeric" value="${est}"></label>
    </div>
    <fieldset><legend>How it went</legend><div class="lv-tags">${B.TAGS.map((t) => `<button data-act="stag" data-tag="${esc(t)}" class="${(s.endTags || []).includes(t) ? "active" : ""}">${esc(t)}</button>`).join("")}</div></fieldset>
    <label>Note<textarea id="lv-snote" rows="2">${esc(s.endNote || "")}</textarea></label>
    <div class="lv-btns"><button class="primary" data-act="end">End session and save to Bankroll</button><button class="link" data-act="discard">Discard session</button></div>
  </div>`;
}

function startSession() {
  const root = state.root;
  const v = (id) => root.querySelector(`#${id}`)?.value ?? "";
  const stakes = B.parseStakes(v("lv-stakes"));
  const buyin = +v("lv-buyin");
  if (!stakes) return fail("Write the stakes like 1/2 or $2/$5.");
  if (!(buyin > 0)) return fail("How much did you buy in for?");
  const rakeId = v("lv-rake");
  const rake = (L.RAKES.find((r) => r[0] === rakeId) || L.RAKES[0])[2];
  const seats = +v("lv-seats") || 9;
  const straddle = Math.max(0, +v("lv-straddle") || 0);
  if (straddle && straddle < stakes.bb * 2 - 1e-9) return fail("A straddle is at least two big blinds (0 for none).");
  const s = L.newSession({ ...stakes, cur: stakes.cur || "$", buyin, venue: v("lv-venue"), seats, straddle, rake });
  state.live.active = s;
  state.live.prefs = { ...state.live.prefs, stakes: v("lv-stakes"), buyin, seats, straddle, rake: rakeId, venue: v("lv-venue"), nextSeat: null };
  state.live.draft = null;
  state.tab = "log";
  state.message = "";
  state.setup = { seat: null, cards: [] };
  save();
  render();
}

function fail(msg) {
  state.message = msg;
  render();
}

function endSession() {
  const s = state.live.active;
  const root = state.root;
  const cashout = +root.querySelector("#lv-cashout").value;
  if (!Number.isFinite(cashout) || cashout < 0) return fail("How much did you cash out?");
  const data = B.loadBankroll();
  const logged = B.cleanSession(L.toBankroll(s, { cashout, hands: +root.querySelector("#lv-hands").value, tags: s.endTags || [], note: root.querySelector("#lv-snote").value }));
  data.sessions = [...data.sessions.filter((x) => x.id !== logged.id), logged];
  if (!B.saveBankroll(data)) return fail("The browser wouldn't save the session.");
  state.live.last = { ...s, stack: cashout };
  state.live.active = null;
  state.live.draft = null;
  state.message = `Saved to your Bankroll: ${money(cashout - L.boughtIn(s), s.cur, true)} over ${clock(s)}.`;
  save();
  render();
  state.hooks.onSessionSaved?.();
}

// ---- Saving a hand -----------------------------------------------------------------------------

async function saveHand() {
  const s = state.live.active;
  const d = state.live.draft;
  const log = d.log;
  if (!L.ready(log).ok) return;
  const id = d.key ? d.key.split("|")[1] : L.handId(log.t);
  const text = L.handText(log, { id, session: s.id, venue: s.venue });
  const { hands, skipped } = parseHands(text);
  if (!hands.length) return fail(`The hand couldn't be read back: ${skipped[0]?.reason || "unknown problem"}.`);
  const key = hands[0].key;
  try {
    if (d.key) await D.replaceText(text);
    else await D.importText(text);
  } catch (e) {
    return fail(`The browser wouldn't save the hand: ${e.message}`);
  }
  const net = L.payout(log).net[log.hero];
  const old = s.hands.find((h) => h.key === key);
  let oldNet = 0;
  try {
    oldNet = old ? L.payout(old.log).net[old.log.hero] : 0;
  } catch {}
  s.stack = r2(s.stack + net - oldNet);
  s.hands = [...s.hands.filter((h) => h.key !== key), { key, log }];
  if (!d.key) state.live.prefs = { ...state.live.prefs, nextSeat: (log.hero - 1 + log.n) % log.n };
  state.live.draft = null;
  state.saved = { key, net };
  state.setup = { seat: null, cards: [] };
  state.message = "";
  save();
  render();
  refreshRows();
}

function setDraft(log) {
  state.live.draft = { ...state.live.draft, log };
  state.message = "";
  save();
  render();
}

function tryAct(fn) {
  const d = state.live.draft;
  try {
    setDraft(fn(d.log));
  } catch (e) {
    fail(e.message);
  }
}

// ---- Taps --------------------------------------------------------------------------------------

function onClick(e) {
  const b = e.target.closest("[data-act]");
  if (!b || !state.root.contains(b)) return;
  const act = b.dataset.act;
  const s = state.live.active;
  const d = state.live.draft;
  switch (act) {
    case "start": return startSession();
    case "quiet": {
      if (!s) return;
      s.quiet = [...(s.quiet || []), b.dataset.warn];
      save();
      return render();
    }
    case "tab":
      state.tab = b.dataset.tab;
      state.message = "";
      render();
      if (state.tab === "review") refreshRows();
      return;
    case "seat":
      state.setup.seat = +b.dataset.p;
      return render();
    case "card": return pickCard(b.dataset.target, b.dataset.card);
    case "begin": {
      const seat = state.setup.seat ?? state.live.prefs.nextSeat;
      if (seat == null || state.setup.cards.length !== 2) return;
      const hs = +state.root.querySelector("#lv-hstack").value || s.stack;
      const os = +state.root.querySelector("#lv-ostack").value || null;
      const log = L.newLog(s, { hero: seat, cards: L.comboOf(...state.setup.cards), heroStack: hs, othersStack: os });
      state.live.draft = { log };
      state.saved = null;
      return setDraft(log);
    }
    case "do": {
      const kind = b.dataset.kind;
      const to = b.dataset.to != null ? +b.dataset.to : undefined;
      return tryAct((log) => L.act(log, { kind, to }));
    }
    case "custom": {
      const to = +state.root.querySelector("#lv-amount").value;
      if (!(to > 0)) return fail("Type the amount the bet or raise makes it, in total.");
      return tryAct((log) => L.act(log, { kind: b.dataset.kind, to }));
    }
    case "foldto": return tryAct((log) => L.foldTo(log, +b.dataset.p));
    case "restfold": return tryAct((log) => L.restFold(log));
    case "undo":
      state.pick = null;
      state.picked = [];
      return tryAct((log) => L.undo(log));
    case "cancel":
      state.live.draft = null;
      state.pick = null;
      save();
      return render();
    case "skip-board": return tryAct((log) => ({ ...log, result: { winners: [] } }));
    case "show":
      state.pick = `shown:${b.dataset.p}`;
      state.picked = [];
      return render();
    case "unshow": {
      const p = b.dataset.p;
      return tryAct((log) => {
        const shown = { ...log.shown };
        delete shown[p];
        return { ...log, shown, result: null };
      });
    }
    case "winner": {
      const st = L.replay(d.log);
      const left = st.players.filter((pl) => !pl.folded).map((pl) => pl.p);
      const winners = b.dataset.p === "split" ? left : [+b.dataset.p];
      return tryAct((log) => ({ ...log, result: { winners } }));
    }
    case "tag": {
      const t = b.dataset.tag;
      return tryAct((log) => ({ ...log, tags: log.tags?.includes(t) ? log.tags.filter((x) => x !== t) : [...(log.tags || []), t] }));
    }
    case "save": return saveHand();
    case "dismiss":
      state.saved = null;
      return render();
    case "open": return state.hooks.onOpenHand?.(b.dataset.key);
    case "edit": {
      const h = s.hands.find((x) => x.key === b.dataset.key);
      if (!h) return;
      state.live.draft = { log: h.log, key: h.key };
      state.tab = "log";
      state.saved = null;
      save();
      return render();
    }
    case "delete": return deleteHand(b.dataset.key);
    case "lookup-hand": return lookupFromHand(b.dataset.key);
    case "export": return exportHands(b.dataset.which === "last" ? state.live.last : s);
    case "lkmode":
      state.lk.mode = b.dataset.mode;
      render();
      if (state.lk.mode === "post") runPostLookup();
      return;
    case "lkseat":
      state.lk.seat = +b.dataset.p;
      state.lk.sit = null;
      return render();
    case "sit":
      state.lk.sit = b.dataset.sit;
      return render();
    case "cls":
      state.lk.cls = b.dataset.cls;
      return render();
    case "lkraiser":
      state.lk.raiser = +b.dataset.p;
      if (state.lk.caller === state.lk.raiser) state.lk.caller = 5;
      if (state.lk.caller === state.lk.raiser) state.lk.caller = 4;
      return relook();
    case "lkcaller":
      state.lk.caller = +b.dataset.p;
      return relook();
    case "lkpot":
      state.lk.pot = b.dataset.pot;
      return relook();
    case "lkyou":
      state.lk.you = b.dataset.you;
      return relook();
    case "lkclear":
      state.lk[b.dataset.what] = [];
      state.lk.out = "";
      return render();
    case "setstack": {
      const v = +state.root.querySelector("#lv-stack").value;
      if (!(v >= 0)) return fail("Type the chips in front of you.");
      s.stack = r2(v);
      state.message = `Stack set to ${money(s.stack, s.cur)}.`;
      save();
      return render();
    }
    case "rebuy": {
      const v = +state.root.querySelector("#lv-rebuy").value;
      if (!(v > 0)) return fail("Type how much you added.");
      state.live.active = L.addBuyin(s, v);
      state.message = `Added ${money(v, s.cur)}.`;
      save();
      return render();
    }
    case "stag": {
      const t = b.dataset.tag;
      const tags = s.endTags || [];
      s.endTags = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t];
      save();
      return render();
    }
    case "end": return endSession();
    case "discard":
      if (!b.dataset.sure) {
        b.dataset.sure = "1";
        b.textContent = "Tap again to discard (hands stay in the Hands tab)";
        return;
      }
      state.live.active = null;
      state.live.draft = null;
      state.message = "";
      save();
      return render();
  }
}

function relook() {
  state.lk.out = "";
  render();
  runPostLookup();
}

function pickCard(target, card) {
  if (target === "hero") {
    const cards = state.setup.cards;
    state.setup.cards = cards.includes(card) ? cards.filter((c) => c !== card) : cards.length >= 2 ? [cards[1], card] : [...cards, card];
    return render();
  }
  if (target === "board") return tryAct((log) => L.addBoard(log, card));
  if (target.startsWith("shown:")) {
    const p = target.slice(6);
    state.picked = state.picked.includes(card) ? state.picked.filter((c) => c !== card) : [...state.picked, card];
    if (state.picked.length < 2) {
      // Show the first card as taken.
      const el = state.root.querySelector(`[data-target="${target}"][data-card="${card}"]`);
      el?.classList.toggle("on");
      return;
    }
    const combo = L.comboOf(...state.picked);
    state.pick = null;
    state.picked = [];
    return tryAct((log) => ({ ...log, shown: { ...log.shown, [p]: combo }, result: null }));
  }
  if (target === "lk-flop" || target === "lk-cards") {
    const key = target === "lk-flop" ? "flop" : "cards";
    const want = key === "flop" ? 3 : 2;
    const list = state.lk[key];
    state.lk[key] = list.includes(card) ? list.filter((c) => c !== card) : list.length < want ? [...list, card] : list;
    state.lk.out = "";
    render();
    if (state.lk.flop.length === 3 && state.lk.cards.length === 2) runPostLookup();
  }
}

async function deleteHand(key) {
  const s = state.live.active;
  const h = s.hands.find((x) => x.key === key);
  if (!h) return;
  const btn = state.root.querySelector(`[data-act="delete"][data-key="${CSS.escape(key)}"]`);
  if (btn && !btn.dataset.sure) {
    btn.dataset.sure = "1";
    btn.textContent = "Tap again to delete";
    return;
  }
  try {
    s.stack = r2(s.stack - L.payout(h.log).net[h.log.hero]);
  } catch {}
  s.hands = s.hands.filter((x) => x.key !== key);
  if (state.saved?.key === key) state.saved = null;
  save();
  await D.removeHands([key]);
  render();
}

function onChange(e) {
  const el = e.target;
  if (el.dataset.name != null) {
    const p = el.dataset.name;
    const d = state.live.draft;
    if (!d?.log) return;
    d.log = { ...d.log, names: { ...d.log.names, [p]: el.value } };
    save();
  }
}

function onInput(e) {
  const el = e.target;
  const d = state.live.draft;
  if (el.id === "lv-note" && d?.log) {
    d.log = { ...d.log, note: el.value };
    save();
  } else if (el.id === "lv-snote" && state.live.active) {
    state.live.active.endNote = el.value;
    save();
  } else if (el.id === "lv-hstack") state.setup.heroStack = el.value;
  else if (el.id === "lv-ostack") state.setup.othersStack = el.value;
}
