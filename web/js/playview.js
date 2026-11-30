// The Play tab: whole hands against the solver (play.js), with every decision graded as you go
// and the hand reviewed at the end. Decisions go into the Drill's log, so the Progress tab and
// the leak report count them, and mistakes go into the Drill's Review mistakes.

import * as P from "./play.js";
import * as pf from "./pfpack.js";
import { loadIndex, loadSolution } from "./data.js";
import { solveSubgame, subgameNode } from "./subgame.js";
import { PROFILES, STRENGTHS, profileById, typeNoun } from "./profiles.js";
import { cardsHtml } from "./cards.js";
import { postflopFacts } from "./coach.js";
import * as CV from "./coachview.js";
import * as R from "./review.js";
import { recordDecision } from "./drill.js";

const STORE = "pokertrainer.play.v1";
const SETTINGS = "pokertrainer.play.settings.v1";
const HANDS_KEPT = 200;
const SESSION_KEPT = 30;

const settings = { pack: "100bb", seat: "rotate", opponent: "gto", strength: 1, feedback: "mistakes", fast: true };
const ui = {
  root: null, hooks: {}, index: { spots: [] }, packs: [], packCache: new Map(), cover: new Map(),
  server: false, hand: null, decision: null, seat: 5, ticket: 0, coachOpen: true,
  session: P.emptyStats(), shown: [], view: null,
};
let store = loadStore();

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const num = (x) => String(Math.round(x * 100) / 100);
const bb = (x) => `${num(x)}bb`;
const signed = (x) => `${x > 0.004 ? "+" : x < -0.004 ? "−" : ""}${num(Math.abs(x))}bb`;
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const MARK = { good: "✓", ok: "~", bad: "✗" };

// ---- Stored settings and numbers ----------------------------------------------------------------

function emptyStore() {
  return { all: P.emptyStats(), by: {}, hands: [] };
}

function loadStore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || "null");
    if (s?.all) return { ...emptyStore(), ...s };
  } catch {}
  return emptyStore();
}

function saveStore() {
  try {
    localStorage.setItem(STORE, JSON.stringify(store));
  } catch {}
}

function loadSettings() {
  try {
    Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS) || "{}"));
  } catch {}
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS, JSON.stringify(settings));
  } catch {}
}

// ---- Setting up ---------------------------------------------------------------------------------

export async function initPlay(root, hooks = {}) {
  ui.root = root;
  ui.hooks = hooks;
  loadSettings();
  const [index, pfIndex, status] = await Promise.all([
    loadIndex().catch(() => ({ spots: [], flops: [] })),
    fetch("data/preflop/index.json").then((r) => (r.ok ? r.json() : { packs: [] })).catch(() => ({ packs: [] })),
    fetch("api/status").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  ui.index = index;
  ui.packs = pfIndex.packs || [];
  ui.server = !!status;
  if (!ui.packs.some((p) => p.id === settings.pack)) settings.pack = ui.packs[0]?.id || null;
  if (settings.opponent !== "gto" && !profileById(settings.opponent)) settings.opponent = "gto";

  root.innerHTML = `
    <div class="trainer play">
      <aside class="panel controls">
        <h3>Play against the solver</h3>
        <div id="pl-settings"></div>
        <div id="pl-stats"></div>
      </aside>
      <section class="panel table" id="pl-table"><p class="hint">Dealing…</p></section>
      <aside class="panel detail" id="pl-side"></aside>
    </div>`;
  document.addEventListener("keydown", onKey);
  renderSettings();
  renderStats();
  renderSide();
  await dealHand();
}

/** The chart, loaded once. */
function loadPack(id) {
  if (!ui.packCache.has(id)) {
    const meta = ui.packs.find((p) => p.id === id);
    const url = `data/preflop/${meta?.file}`;
    const p = fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${url}: HTTP ${r.status}`))));
    ui.packCache.set(id, p);
    p.catch(() => ui.packCache.delete(id));
  }
  return ui.packCache.get(id);
}

function env() {
  return { index: ui.index, loadSolution, solveSubgame, subgameNode, fastFold: settings.fast };
}

function opponent() {
  return settings.opponent === "gto" ? null : profileById(settings.opponent);
}

function renderSettings() {
  const el = ui.root.querySelector("#pl-settings");
  const meta = ui.packs.find((p) => p.id === settings.pack);
  const first = 0;
  el.innerHTML = `
    <label>Chart <select id="pl-pack">${ui.packs.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label>
    <p class="meta" id="pl-cover">${esc(meta?.description || "")}</p>
    <label>Your seat <select id="pl-seat">
      <option value="rotate">Moves round, like the button</option>
      ${pf.SEATS.slice(first).map((s, i) => `<option value="${first + i}">${s}</option>`).join("")}
    </select></label>
    <label>Opponents after the flop <select id="pl-opp">
      <option value="gto">GTO (the solver)</option>
      ${PROFILES.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}
    </select></label>
    <label id="pl-strwrap" ${settings.opponent === "gto" ? "hidden" : ""}>How far from GTO <select id="pl-str">
      ${STRENGTHS.map(([v, name]) => `<option value="${v}">${name}</option>`).join("")}
    </select></label>
    <p class="hint" id="pl-opphint">${oppHint()}</p>
    <label>Show the grade <select id="pl-feedback">${P.FEEDBACK.map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}</select></label>
    <label class="check"><input type="checkbox" id="pl-fast"> Fold for me when the chart always folds</label>
    ${ui.server ? "" : `<p class="hint pl-noserver">Without the solver server, hands stop being played at the turn and are run out. Start pt-server (see Run it in the README) to play them to the river.</p>`}`;
  const $ = (id) => el.querySelector(id);
  $("#pl-pack").value = settings.pack;
  $("#pl-seat").value = String(settings.seat);
  $("#pl-opp").value = settings.opponent;
  $("#pl-str").value = String(settings.strength);
  $("#pl-feedback").value = settings.feedback;
  $("#pl-fast").checked = settings.fast;
  $("#pl-pack").onchange = (e) => {
    settings.pack = e.target.value;
    saveSettings();
    renderSettings();
    dealHand();
  };
  $("#pl-seat").onchange = (e) => {
    settings.seat = e.target.value === "rotate" ? "rotate" : +e.target.value;
    saveSettings();
  };
  $("#pl-opp").onchange = (e) => {
    settings.opponent = e.target.value;
    saveSettings();
    $("#pl-strwrap").hidden = settings.opponent === "gto";
    $("#pl-opphint").textContent = oppHint();
  };
  $("#pl-str").onchange = (e) => {
    settings.strength = +e.target.value;
    saveSettings();
  };
  $("#pl-feedback").onchange = (e) => {
    settings.feedback = e.target.value;
    saveSettings();
  };
  $("#pl-fast").onchange = (e) => {
    settings.fast = e.target.checked;
    saveSettings();
  };
  showCoverage();
}

function oppHint() {
  const type = opponent();
  if (!type) return "Every seat plays the chart before the flop, and the player left in the pot plays the solver's strategy for their hand after it.";
  return `Before the flop every seat plays the chart. After it the other player plays like ${typeNoun(type)}: ${type.blurb} Your turn and river decisions are graded against the best play against them; flop decisions against GTO. Changes apply from the next hand.`;
}

/** How much of the chart's flops the library can play, under the chart's description. */
async function showCoverage() {
  const id = settings.pack;
  if (!id) return;
  try {
    if (!ui.cover.has(id)) ui.cover.set(id, P.coverage(await loadPack(id), ui.index));
    const c = ui.cover.get(id);
    const el = ui.root.querySelector("#pl-cover");
    if (!el || settings.pack !== id) return;
    const meta = ui.packs.find((p) => p.id === id);
    const played = c.flops ? c.covered / c.flops : 0;
    const unraked = c.covered > c.raked + 1e-9 ? " The library's spots for it are solved without rake, so flops play as if unraked." : "";
    el.textContent = `${meta?.description || ""} The solved library plays ${pct(played)} of the flops you'll see with this chart; the rest (three-way pots and lines it has no spot for) are run out with no more betting.${unraked}`;
  } catch {}
}

// ---- Dealing and playing --------------------------------------------------------------------------

async function dealHand() {
  const ticket = ++ui.ticket;
  ui.decision = null;
  if (!settings.pack) {
    ui.root.querySelector("#pl-table").innerHTML = `<p class="hint">No preflop charts found in <code>data/preflop/</code>.</p>`;
    return;
  }
  let pack;
  try {
    pack = await loadPack(settings.pack);
  } catch (e) {
    ui.root.querySelector("#pl-table").innerHTML = `<p class="error">Couldn't load the chart: ${esc(e.message)}</p>`;
    return;
  }
  if (ticket !== ui.ticket) return;
  const first = pf.firstSeat(pack);
  for (let tries = 0; tries < 20; tries++) {
    if (settings.seat === "rotate") ui.seat = ui.seat >= first ? P.nextSeat(ui.seat, first) : 5;
    const seat = settings.seat === "rotate" ? ui.seat : Math.max(first, settings.seat);
    ui.hand = P.newHand({ pack, packId: settings.pack, seat, combo: P.dealCombo(), opponent: opponent(), strength: settings.strength });
    ui.hand.number = store.all.hands + 1;
    ui.hand.packName = ui.packs.find((p) => p.id === settings.pack)?.name || settings.pack;
    const done = await playOn(ticket);
    if (done !== "void") return;
  }
}

/** Plays the hand on to your next decision or its end. Returns "void" for a hand dealt again. */
async function playOn(ticket) {
  const hand = ui.hand;
  const table = ui.root.querySelector("#pl-table");
  table.classList.add("waiting");
  let res;
  try {
    res = await P.advance(hand, env());
  } catch (e) {
    if (ticket !== ui.ticket) return null;
    table.classList.remove("waiting");
    table.innerHTML = `<p class="error">The hand stopped: ${esc(e.message)}</p><div class="next"><button id="pl-next" class="primary">Deal a new hand <kbd>Space</kbd></button></div>`;
    table.querySelector("#pl-next").onclick = () => dealHand();
    ui.view = "over";
    return null;
  }
  if (ticket !== ui.ticket) return null;
  table.classList.remove("waiting");
  if (res.type === "decision") {
    ui.decision = res.decision;
    renderDecision(hand, res.decision);
    return "decision";
  }
  if (hand.result.how === "void") return "void";
  finishHand(hand);
  if (hand.fastFolded && !hand.decisions.length) {
    // Folded for you: straight on to the next hand, with a note of what it was.
    ui.lastFolded = hand;
    return dealHand();
  }
  renderSummary(hand);
  return "over";
}

function answer(choice) {
  const hand = ui.hand;
  const d = ui.decision;
  if (!hand || !d || d.choice !== undefined) return;
  P.act(hand, d, choice, env());
  d.schedule = recordDecision(P.logEntry(d), d.key, d.grade.cls === "good");
  d.facts = factsOf(hand, d).catch(() => null);
  ui.decision = null;
  const show = settings.feedback === "always" || (settings.feedback === "mistakes" && d.grade.cls !== "good");
  if (show) renderVerdict(hand, d);
  else playOn(ui.ticket);
}

function finishHand(hand) {
  P.addHand(ui.session, hand);
  P.addHand(store.all, hand);
  const vs = hand.opponent?.id || "gto";
  store.by[vs] = P.addHand(store.by[vs] || P.emptyStats(), hand);
  if (hand.decisions.length) {
    store.hands.unshift(P.handLine(hand));
    store.hands = store.hands.slice(0, HANDS_KEPT);
    ui.shown.unshift(hand);
    ui.shown = ui.shown.slice(0, SESSION_KEPT);
  }
  saveStore();
  renderStats();
  renderSide();
}

// ---- The coach ----------------------------------------------------------------------------------

/** The coach's facts for one of your decisions (coach.js). */
async function factsOf(hand, d) {
  if (d.street === "preflop") return CV.preflopFacts(hand.pack, d.history, hand.combo, d.choice);
  const post = hand.post;
  const aggressor = CV.aggressorOf(post.spot);
  if (d.post.lib) {
    return CV.libraryFacts({ sol: post.sol, node: d.post.node, combo: hand.combo, board: post.flop, names: d.names, chosen: d.choice, aggressor });
  }
  return postflopFacts({ node: d.post.node, combo: hand.combo, names: d.names, chosen: d.choice, aggressor, facing: CV.facingOf(d.toCall, d.aggressive) });
}

// ---- Drawing the table ----------------------------------------------------------------------------

/** Who each seat is and what it has done: the strip across the top of the table. */
function seatStrip(hand) {
  const last = new Map();
  for (const st of hand.steps) if (st.type === "pre" || st.type === "post") last.set(st.seat, st);
  const post = hand.post;
  const inPot = post ? new Set([hand.seat, post.vseat]) : null;
  return `<div class="seats drillseats">${pf.SEATS.map((name, s) => {
    const st = last.get(s);
    let cls = "";
    let text = "";
    const out = hand.folded.has(s) || (inPot && !inPot.has(s)) || (st?.type === "pre" && st.kind === "fold") || (st?.type === "post" && st.action.type === "fold");
    if (out) [cls, text] = ["folded", "Folded"];
    else if (s === hand.seat) [cls, text] = ["acting", "You"];
    else if (st) text = st.type === "pre" ? cap(P.stepVerb(st, false)).replace(/ to /, " ") : cap(P.stepVerb(st, false));
    else if (hand.invested[s]) text = `In ${num(hand.invested[s])}`;
    if (text.length > 16) text = text.replace(/\s*\(.*\)$/, "");
    const tag = post && s === post.vseat && hand.opponent ? `<small>${esc(hand.opponent.name)}</small>` : "";
    return `<div class="seat ${cls}"><b>${name}</b><span>${esc(text)}</span>${tag}</div>`;
  }).join("")}</div>`;
}

/** The hand so far, a line per street. Other seats' preflop folds are left out. */
function handLog(hand, { reveal = false } = {}) {
  const lines = [{ street: "preflop", cards: null, acts: [] }];
  for (const st of hand.steps) {
    if (st.type === "card") {
      lines.push({ street: st.street, cards: st.cards, acts: [] });
      continue;
    }
    const you = st.seat === hand.seat;
    if (!you && st.type === "pre" && st.kind === "fold") continue;
    const who = you ? (lines.at(-1).acts.length ? "you" : "You") : pf.SEATS[st.seat];
    const chose = you ? P.choseVerb(st) : null;
    let text = `${who} ${chose || P.stepVerb(st, you)}`;
    if (st.grade) text += ` <span class="mark ${st.grade.cls}" title="${st.grade.label}">${MARK[st.grade.cls]}</span>`;
    if (chose) text += ` <span class="meta">(the solver has no strategy for that, so the hand went on as if you'd ${P.stepVerb(st, true)})</span>`;
    else if (st.who === "auto") text += ` <span class="meta">(folded for you)</span>`;
    lines.at(-1).acts.push(text);
  }
  if (reveal && hand.result?.shown?.length) {
    lines.push({ street: "showdown", cards: null, acts: hand.result.shown.map((x) => `${pf.SEATS[x.seat]} shows ${cardsHtml(x.combo, "tiny")} (${x.name})`) });
  }
  const quiet = (l, i) => (l.street === "preflop" ? (hand.steps.some((st) => st.type === "pre") ? " Folds to you." : " You're first to act.") : i === lines.length - 1 ? "" : " (no bets)");
  return `<div class="handlog">${lines.map((l, i) => `<p><b>${cap(l.street)}</b>${l.cards ? ` ${cardsHtml(l.cards, "tiny")}` : ""}${
    l.acts.length ? ` ${l.acts.join(", ")}.` : quiet(l, i)}</p>`).join("")}</div>`;
}

function headline(hand) {
  const vs = hand.opponent ? `vs ${esc(hand.opponent.name)}` : "vs GTO";
  return `Hand ${hand.number} · ${esc(hand.packName)} · ${vs}`;
}

function potLine(hand, d) {
  if (d.street === "preflop") return `Pot <b>${bb(d.pot)}</b>${d.toCall > 0 && d.actions.some((a) => a.kind === "call") ? ` · <b>${bb(d.toCall)}</b> to call` : ""}`;
  const villain = pf.SEATS[hand.post.vseat];
  return `Pot <b>${bb(d.pot)}</b>${d.toCall > 0 ? ` · ${villain} ${d.leak.type === "raise" ? "raised" : "bet"}, you face <b>${bb(d.toCall)}</b>` : ""}`;
}

function renderDecision(hand, d) {
  ui.view = "decision";
  const table = ui.root.querySelector("#pl-table");
  const where = d.hero ? ` (${d.hero === "oop" ? "out of position" : "in position"})` : "";
  const folded = ui.lastFolded && ui.lastFolded.number === hand.number - 1
    ? `<p class="meta pl-folded">Folded for you last hand: ${cardsHtml(ui.lastFolded.combo, "tiny")} in the ${pf.SEATS[ui.lastFolded.seat]}.</p>` : "";
  ui.lastFolded = null;
  table.innerHTML = `
    ${folded}
    <p class="spotname">${headline(hand)}</p>
    ${seatStrip(hand)}
    ${hand.board ? `<div class="board">${cardsHtml(hand.board, "big")}</div>` : ""}
    ${handLog(hand)}
    <p class="pot">${potLine(hand, d)}</p>
    <div class="hero"><span>You are <b>${pf.SEATS[hand.seat]}</b>${where} with</span><div class="hole">${cardsHtml(hand.combo, "big")}</div></div>
    <div class="answers">${d.actions.map((a, i) => `<button data-i="${i}"><kbd>${i + 1}</kbd>${esc(a.text)}</button>`).join("")}</div>
    <div id="pl-result"></div>`;
  table.querySelector(".answers").onclick = (e) => {
    const i = e.target.closest("button")?.dataset.i;
    if (i !== undefined) answer(+i);
  };
}

/** "Call 40%, Raise to 16.2 10%": the other actions the solver mixes in. */
function mixText(d) {
  return d.actions.map((a, i) => (i !== d.best && d.freq[i] >= 0.02 ? `${a.text} ${pct(d.freq[i])}` : null)).filter(Boolean).join(", ") || "nothing else";
}

function scheduleNote(d) {
  if (!d.schedule) return "";
  return `<p class="schedule saved">Saved to Review mistakes in the Drill: it comes back ${R.whenText(d.schedule.due, Date.now())}.</p>`;
}

/** The grade of a decision, with the solver's numbers and the coach, before the hand goes on. */
function renderVerdict(hand, d) {
  ui.view = "verdict";
  const table = ui.root.querySelector("#pl-table");
  table.querySelectorAll(".answers button").forEach((b, i) => {
    b.disabled = true;
    if (i === d.choice) b.classList.add("chosen");
  });
  table.querySelector("#pl-result").innerHTML = verdictHtml(hand, d, { next: hand.over ? "See the hand" : "Continue" });
  table.querySelector("#pl-next").onclick = () => (hand.over ? (renderSummary(hand), null) : playOn(ui.ticket));
  wireCoach(table.querySelector("#pl-result"), d);
}

function verdictHtml(hand, d, { next = null } = {}) {
  const g = d.grade;
  const lossPct = d.pot > 0 ? (d.lossBb / d.pot) * 100 : 0;
  const best = d.ev[d.best];
  const sign = d.street === "preflop";
  const evText = (x) => `${sign && x >= 0 ? "+" : ""}${x.toFixed(2)}bb`;
  const gto = d.gtoFreq !== undefined;
  let why;
  if (g.cls === "good") {
    why = d.lossBb < 0.005 ? (d.freq[d.choice] > 0.98 ? "The solver always plays this." : "The best play.") : `The solver plays this ${pct(d.freq[d.choice])} of the time.`;
  } else {
    why = `The best play is ${esc(d.actions[d.best].text)}${d.freq[d.best] < 0.98 ? `, mixed with ${esc(mixText(d))}` : ""}.`;
  }
  const basis = d.basis === "exploit" ? `<p class="vsgto">Graded against the best play against ${esc(typeNoun(hand.opponent || { name: "this player type" }))}.</p>`
    : d.street === "flop" && hand.opponent ? `<p class="meta">Flop decisions are graded against GTO: the library's flops are solved without the player type.</p>` : "";
  const rows = d.actions.map((a, i) => `<tr class="${i === d.choice ? "chosen" : ""}">
      <td><i style="background:${a.color}"></i>${esc(a.text)}</td>
      <td><div class="mini"><span style="width:${d.freq[i] * 100}%;background:${a.color}"></span></div>${pct(d.freq[i])}</td>
      ${gto ? `<td class="gtocol">${d.gtoFreq ? pct(d.gtoFreq[i]) : "–"}</td>` : ""}
      <td class="${i === d.best ? "best" : ""}">${evText(d.ev[i])}</td>
      <td>${(best - d.ev[i]).toFixed(2)}</td></tr>`).join("");
  return `
    <div class="verdict ${g.cls}"><b>${g.label}</b> · EV lost ${d.lossBb.toFixed(2)}bb (${lossPct.toFixed(1)}% of pot). ${why}</div>
    ${scheduleNote(d)}
    <table class="combos result">
      <thead><tr><th>Action</th><th>${gto ? "Exploit" : "Solver frequency"}</th>${gto ? "<th>GTO</th>" : ""}<th>EV</th><th>Loss</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${basis}
    <p class="hint">${d.evNote} Loss is the gap to the best action.</p>
    ${next ? `<div class="next"><button id="pl-next" class="primary">${next} <kbd>Space</kbd></button></div>` : ""}
    <details class="coach pl-coach" ${ui.coachOpen ? "open" : ""}>
      <summary>Coach: why the solver plays it this way</summary>
      <div class="pl-coachbody"><p class="meta">Working it out…</p></div>
    </details>`;
}

function wireCoach(el, d) {
  const det = el.querySelector(".pl-coach");
  if (!det) return;
  const draw = async () => {
    const body = det.querySelector(".pl-coachbody");
    if (d.coachHtml) {
      body.innerHTML = d.coachHtml;
      return;
    }
    const expl = CV.explain(await d.facts);
    d.coachHtml = expl ? CV.explanationHtml(expl) : `<p class="meta">The coach has nothing to add for this decision.</p>`;
    body.innerHTML = d.coachHtml;
  };
  det.ontoggle = () => {
    ui.coachOpen = det.open;
    if (det.open) draw();
  };
  if (det.open) draw();
}

/** How the hand ended, in a sentence. */
function endingText(hand) {
  const r = hand.result;
  const won = r.net > 0.004;
  const amount = won ? `You win ${bb(r.net)}.` : r.net < -0.004 ? `You lose ${bb(-r.net)}.` : "You break even.";
  if (r.how === "walk") return `Everyone folds to you. ${amount}`;
  if (r.how === "fold") {
    if (!r.won) return r.forced ? `The hand ends there, since the solver folds your hand. ${amount}` : `You fold. ${amount}`;
    return `${pf.SEATS[hand.post?.vseat ?? hand.seat]} folds. ${amount}`;
  }
  if (r.how === "showdown") {
    const you = `You have ${r.name}`;
    if (r.split) return `${you}: a split pot. ${amount}`;
    if (r.won) return `${you} and win. ${amount}`;
    const winner = r.shown.find((x) => x.won);
    return `${winner ? `${pf.SEATS[winner.seat]} wins with ${winner.name}` : "You lose"}. ${amount}`;
  }
  return amount;
}

function renderSummary(hand) {
  ui.view = "over";
  const table = ui.root.querySelector("#pl-table");
  const total = hand.decisions.reduce((s, d) => s + d.lossBb, 0);
  const notes = [hand.result.why && P.WHY[hand.result.why], ...hand.notes.map((n) => P.NOTES[n])].filter(Boolean);
  const rows = hand.decisions.map((d, i) => `<tr data-i="${i}"><td>${cap(d.street)}</td><td>${esc(d.actions[d.choice].text)}</td><td>${esc(d.actions[d.best].text)}</td>
    <td><span class="mark ${d.grade.cls}">${MARK[d.grade.cls]}</span> ${d.grade.label}</td><td>${d.lossBb.toFixed(2)}</td></tr>`).join("");
  table.innerHTML = `
    <p class="spotname">${headline(hand)} · hand over</p>
    ${seatStrip(hand)}
    ${hand.board ? `<div class="board">${cardsHtml(hand.board, "big")}</div>` : ""}
    ${handLog(hand, { reveal: true })}
    <p class="line pl-ending ${hand.result.net > 0.004 ? "won" : hand.result.net < -0.004 ? "lost" : ""}">${endingText(hand)}</p>
    ${notes.map((n) => `<p class="meta">${esc(n)}</p>`).join("")}
    <div class="hero"><span>You were <b>${pf.SEATS[hand.seat]}</b> with</span><div class="hole">${cardsHtml(hand.combo, "big")}</div></div>
    ${hand.decisions.length ? `<table class="combos result pl-decisions">
      <thead><tr><th>Street</th><th>You</th><th>Best</th><th>Grade</th><th>EV lost</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="meta">EV lost this hand: <b>${total.toFixed(2)}bb</b>. What you win or lose in one hand is mostly luck; the EV you give up is what costs you over time.</p>` : ""}
    <div class="next"><button id="pl-next" class="primary">Next hand <kbd>Space</kbd></button></div>
    ${hand.decisions.length ? `<details class="coach" id="pl-review" ${ui.coachOpen ? "open" : ""}>
      <summary>Coach's review, decision by decision</summary>
      <div id="pl-reviewbody"><p class="meta">Working it out…</p></div>
    </details>` : ""}`;
  table.querySelector("#pl-next").onclick = () => dealHand();
  const review = table.querySelector("#pl-review");
  if (review) {
    review.ontoggle = () => (ui.coachOpen = review.open);
    renderReview(hand);
  }
}

/** Each of your decisions: the grade, the coach's reasons, and the numbers a click away. */
async function renderReview(hand) {
  for (const d of hand.decisions) d.facts ??= factsOf(hand, d).catch(() => null);
  const facts = await Promise.all(hand.decisions.map((d) => d.facts));
  const body = ui.root.querySelector("#pl-reviewbody");
  if (!body || ui.view !== "over") return;
  body.innerHTML = hand.decisions.map((d, i) => {
    const expl = CV.explain(facts[i]);
    const head = `<h4>${cap(d.street)}: you ${esc(d.actions[d.choice].text.toLowerCase())} <span class="mark ${d.grade.cls}" title="${d.grade.label}">${MARK[d.grade.cls]}</span>
      ${d.grade.cls === "good" ? "" : `<small class="meta">best: ${esc(d.actions[d.best].text)}, ${d.lossBb.toFixed(2)}bb lost</small>`}</h4>`;
    const why = expl ? expl.items.filter((it) => it.key === "why" || it.key === "caution") : [];
    const rest = expl ? expl.items.filter((it) => it.key !== "why" && it.key !== "caution") : [];
    return `<div class="coach-step">${head}
      ${expl ? CV.explanationHtml({ headline: expl.headline, items: why }) : `<p class="meta">The coach couldn't explain this one.</p>`}
      <details class="coach-more"><summary>The solver's numbers${rest.length ? ", board, ranges and sizing" : ""}</summary>
        ${verdictHtml(hand, d).replace(/<details class="coach pl-coach"[\s\S]*<\/details>/, "")}
        ${rest.length ? CV.explanationHtml({ headline: "", items: rest }, { headline: false }) : ""}
      </details>
    </div>`;
  }).join("");
}

// ---- Numbers and the hands played -------------------------------------------------------------------

function statBlock(t) {
  const r = P.rates(t);
  const n100 = (x) => (x == null ? "–" : `${x > 0.04 ? "+" : x < -0.04 ? "−" : ""}${Math.abs(x).toFixed(1)}`);
  return `<div class="stats">
    <div><b>${t.hands}</b><span>hands</span></div>
    <div><b class="${t.net > 0.004 ? "pos" : t.net < -0.004 ? "neg" : ""}">${signed(t.net)}</b><span>won (${n100(r.net100)}bb/100)</span></div>
    <div><b>${r.loss100 == null ? "–" : r.loss100.toFixed(1)}</b><span>bb/100 of EV given up</span></div>
    <div><b>${r.accuracy == null ? "–" : pct(r.accuracy)}</b><span>of ${t.decisions} decision${t.decisions === 1 ? "" : "s"} correct</span></div>
  </div>`;
}

function renderStats() {
  const el = ui.root.querySelector("#pl-stats");
  if (!el) return;
  const vs = settings.opponent;
  const typed = vs !== "gto" && store.by[vs]?.hands ? `<h3 class="statshead">vs ${esc(profileById(vs)?.name || vs)}</h3>${statBlock(store.by[vs])}` : "";
  el.innerHTML = `
    <h3 class="statshead">This session</h3>
    ${statBlock(ui.session)}
    <h3 class="statshead">All time</h3>
    ${statBlock(store.all)}
    ${typed}
    <p class="hint">Won is what the cards gave you, which swings a lot. EV given up is what your decisions cost against the solver's: the number to bring down.</p>
    <p class="statlinks">${ui.hooks.onOpenProgress ? `<button class="link" id="pl-progress">Your progress</button>` : ""}<button class="link" id="pl-newsession">New session</button><button class="link" id="pl-reset">Reset these numbers</button></p>`;
  el.querySelector("#pl-progress")?.addEventListener("click", () => ui.hooks.onOpenProgress());
  el.querySelector("#pl-newsession").onclick = () => {
    ui.session = P.emptyStats();
    ui.shown = [];
    renderStats();
    renderSide();
  };
  el.querySelector("#pl-reset").onclick = () => {
    store = emptyStore();
    ui.session = P.emptyStats();
    ui.shown = [];
    saveStore();
    renderStats();
    renderSide();
  };
}

function renderSide() {
  const el = ui.root.querySelector("#pl-side");
  if (!el) return;
  if (!ui.shown.length) {
    el.innerHTML = `<h3>Hands this session</h3><p class="hint">Hands where you made a decision show up here when they're over. Click one to look at it again.<span class="keys-hint"> Keys 1 to 9 pick an action, Space goes on.</span></p>`;
    return;
  }
  el.innerHTML = `<h3>Hands this session</h3>
    <ol class="history pl-hands">${ui.shown.map((h, i) => {
      const loss = h.decisions.reduce((s, d) => s + d.lossBb, 0);
      const bad = h.decisions.filter((d) => d.grade.cls !== "good").length;
      return `<li class="${bad ? (loss / Math.max(1, h.result.pot || h.pot) > 0.1 ? "bad" : "ok") : "good"}" data-i="${i}" title="Show this hand">
        <span>${pf.SEATS[h.seat]} ${cardsHtml(h.combo, "tiny")}${h.board ? ` · ${cardsHtml(h.board, "tiny")}` : ""}</span>
        <span><b class="${h.result.net > 0.004 ? "pos" : h.result.net < -0.004 ? "neg" : ""}">${signed(h.result.net)}</b>
          <span class="meta">· ${h.decisions.length} decision${h.decisions.length === 1 ? "" : "s"}${bad ? `, ${bad} wrong` : ""} · ${loss.toFixed(2)}bb EV lost</span></span></li>`;
    }).join("")}</ol>`;
  el.querySelector(".pl-hands").onclick = (e) => {
    const i = e.target.closest("li")?.dataset.i;
    if (i === undefined) return;
    ++ui.ticket;
    ui.decision = null;
    renderSummary(ui.shown[+i]);
  };
}

function onKey(e) {
  const root = ui.root;
  if (!root?.isConnected || root.hidden || root.closest("[hidden]")) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (ui.view === "decision" && ui.decision && /^[1-9]$/.test(e.key)) {
    const i = +e.key - 1;
    if (i < ui.decision.actions.length) answer(i);
  } else if ((ui.view === "verdict" || ui.view === "over") && (e.key === " " || e.key === "Enter")) {
    e.preventDefault();
    root.querySelector("#pl-next")?.click();
  }
}

