// Opponents tab: the players in your imported hands, with their stats, the player type each one
// plays like, what to do against them, and ways to practice it: drill the hands you played
// against them, or drill and solve against their player type.

import * as O from "./opponents.js";
import * as D from "./handdata.js";
import { cardsHtml } from "./cards.js";
import { PROFILES } from "./profiles.js";

const PREFS = "pokertrainer.opponentsview.v1";
const MINS = [[20, "20+ hands"], [50, "50+ hands"], [100, "100+ hands"], [300, "300+ hands"]];
const SORTS = {
  hands: (p) => p.hands, name: (p) => p.name.toLowerCase(), vpip: (p) => O.rate(p.vpip) ?? -1, pfr: (p) => O.rate(p.pfr) ?? -1,
  threebet: (p) => O.rate(p.threebet) ?? -1, af: (p) => (p.af === null ? -1 : Math.min(p.af, 99)), foldCbet: (p) => O.rate(p.foldCbet) ?? -1,
  wtsd: (p) => O.rate(p.wtsd) ?? -1, per100: (p) => p.per100, vs: (p) => p.withHero.heroNet, last: (p) => p.last,
};

const state = {
  root: null,
  hooks: {},
  players: [],
  notes: {},
  min: 20,
  sort: "hands",
  dir: -1,
  search: "",
  open: null, // the player shown in detail
  total: 0, // hands imported
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x) => (x === null || x === undefined ? "–" : `${Math.round(x * 100)}`);
const signed = (x, d = 1) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}`;
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;
const dateText = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "no date");
const afText = (af) => (af === null ? "–" : af === Infinity ? "∞" : af.toFixed(1));

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || "{}");
    if (MINS.some(([n]) => n === p.min)) state.min = p.min;
    if (SORTS[p.sort]) state.sort = p.sort;
    if (p.dir === 1 || p.dir === -1) state.dir = p.dir;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ min: state.min, sort: state.sort, dir: state.dir }));
  } catch {}
}

export async function initOpponents(root, hooks = {}) {
  state.root = root;
  state.hooks = hooks;
  loadPrefs();
  root.innerHTML = `<div class="opponents"><div id="op-body"></div></div>`;
  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  root.addEventListener("change", onChange);
  D.onHandsChange(() => {
    if (!root.hidden) refreshOpponents();
  });
  await refreshOpponents();
}

export async function refreshOpponents() {
  const rows = await D.loadRows();
  state.total = rows.length;
  state.players = O.opponentStats(rows, { min: 1 });
  state.notes = O.loadNotes();
  render();
}

/** The type you set for a player, or the one their stats show. */
function typeOf(p) {
  const set = state.notes[p.key]?.type;
  if (set === "none") return { id: null, name: null, set: true };
  if (set) return { id: set, name: O.profileById(set)?.name, set: true };
  return { id: p.type.id, name: p.type.name, set: false };
}

function visible() {
  const q = state.search.trim().toLowerCase();
  const key = SORTS[state.sort];
  return state.players
    .filter((p) => p.hands >= state.min && (!q || p.name.toLowerCase().includes(q)))
    .sort((a, b) => {
      const x = key(a);
      const y = key(b);
      return (x < y ? -1 : x > y ? 1 : 0) * state.dir || b.hands - a.hands;
    });
}

function render() {
  const body = state.root.querySelector("#op-body");
  if (!state.total) {
    body.innerHTML = `<section class="panel op-empty"><h3>Opponents</h3>
      <p>Import your hand histories in the Hands tab, and every player you've played with shows up here with their stats, the player type they play like and what to do against them.</p>
      <button class="primary" data-act="hands">Go to Hands</button></section>`;
    return;
  }
  const list = visible();
  if (state.open && !state.players.some((p) => p.key === state.open)) state.open = null;
  const open = state.players.find((p) => p.key === state.open);
  body.innerHTML = `
    <section class="panel op-listpanel">
      <div class="op-filters">
        <h3>Opponents</h3>
        <input type="search" id="op-search" placeholder="Find a player" value="${esc(state.search)}">
        <select id="op-min">${MINS.map(([n, label]) => `<option value="${n}" ${n === state.min ? "selected" : ""}>${label}</option>`).join("")}</select>
      </div>
      <p class="meta">${plural(list.length, "player")} with ${state.min} or more hands, from ${plural(state.total, "hand")} you imported. Stats are percentages; click a player for their profile.</p>
      ${list.length ? table(list) : `<p class="hint">No player has ${state.min} hands with you yet. Pick a lower number above, or import more hands.</p>`}
    </section>
    <section class="panel op-detail" id="op-detail">${open ? detail(open) : `<p class="hint">Pick a player to see their profile: what they do too much or too little, what to do about it, and the hands they showed down.</p>`}</section>`;
}

function th(id, label, title) {
  const on = state.sort === id;
  return `<th class="${on ? "sorted" : ""}" title="${esc(title)}"><button data-sort="${id}">${label}${on ? (state.dir < 0 ? " ↓" : " ↑") : ""}</button></th>`;
}

function table(list) {
  return `<div class="op-tablewrap"><table class="combos op-table">
    <thead><tr>${th("name", "Player", "Name")}${th("hands", "Hands", "Hands dealt in with you")}${th("vpip", "VPIP", "Plays a hand: calls or raises preflop")}${th("pfr", "PFR", "Raises preflop")}${th("threebet", "3B", "3-bets against a raise")}${th("foldCbet", "FCB", "Folds to a flop c-bet")}${th("af", "AF", "Aggression after the flop: (bets + raises) / calls")}${th("wtsd", "WTSD", "Goes to showdown after seeing the flop")}<th title="The player type their stats match">Type</th>${th("vs", "You vs", "Your result in bb in hands you both played")}</tr></thead>
    <tbody>${list.map((p) => {
      const t = typeOf(p);
      return `<tr data-key="${esc(p.key)}" class="${p.key === state.open ? "chosen" : ""}">
        <td><b>${esc(p.name)}</b><small>${esc(p.site)} · ${esc(p.type.style || "")}</small></td>
        <td>${p.hands.toLocaleString()}</td><td>${pct(O.rate(p.vpip))}</td><td>${pct(O.rate(p.pfr))}</td><td>${pct(O.rate(p.threebet))}</td>
        <td>${pct(O.rate(p.foldCbet))}</td><td>${afText(p.af)}</td><td>${pct(O.rate(p.wtsd))}</td>
        <td>${t.name ? `<span class="op-type${t.set ? " set" : ""}">${esc(t.name)}</span>` : ""}</td>
        <td class="${p.withHero.heroNet > 0 ? "up" : p.withHero.heroNet < 0 ? "down" : ""}">${p.withHero.hands ? signed(p.withHero.heroNet) : "–"}</td></tr>`;
    }).join("")}</tbody></table></div>`;
}

function statRow(p, s) {
  const pair = p[s.id];
  const v = O.rate(pair);
  if (v === null) return `<tr class="na"><td title="${esc(s.long)}">${esc(s.name)}</td><td>–</td><td>${pct(s.band[0])}–${pct(s.band[1])}</td><td>no chances yet</td></tr>`;
  const side = v > s.band[1] ? "high" : v < s.band[0] ? "low" : "";
  const few = pair[1] < s.min;
  return `<tr class="${side}${few ? " few" : ""}"><td title="${esc(s.long)}">${esc(s.name)}</td><td><b>${pct(v)}</b>${side ? `<span class="op-flag">${side === "high" ? "high" : "low"}</span>` : ""}</td>
    <td>${pct(s.band[0])}–${pct(s.band[1])}</td><td>${pair[0]} of ${pair[1]}${few ? " · few" : ""}</td></tr>`;
}

function detail(p) {
  const t = typeOf(p);
  const note = state.notes[p.key]?.note || "";
  const profile = t.id ? O.profileById(t.id) : null;
  const ex = p.exploits;
  const opens = ["EP1", "EP2", "EP3", "UTG", "HJ", "CO", "BTN", "SB"].filter((x) => p.opens[x]?.[1]).map((x) => `${x} ${pct(p.opens[x][0] / p.opens[x][1])}% <small>(${p.opens[x][1]})</small>`);
  const sigText = (s) => {
    const st = O.STAT[s.stat];
    const v = s.stat === "af" ? afText(s.value) : `${pct(s.value)}%`;
    return `${st ? st.name : s.stat === "riverBetWon" ? "River bets that won at showdown" : s.stat === "af" ? "AF" : s.stat} ${v}`;
  };
  return `
    <div class="op-head">
      <div><h3>${esc(p.name)}</h3><p class="meta">${esc(p.site)} · ${plural(p.hands, "hand")} · ${dateText(p.first === Infinity ? 0 : p.first)} to ${dateText(p.last)}</p></div>
      <button class="secondary" data-act="close" aria-label="Close">Close</button>
    </div>
    <div class="op-tiles">
      <div><span>Style</span><b>${esc(p.type.style || "Too few hands")}</b><small>VPIP ${pct(O.rate(p.vpip))} · PFR ${pct(O.rate(p.pfr))} · AF ${afText(p.af)}</small></div>
      <div><span>Plays like</span><b>${t.name ? esc(t.name) : "No clear type"}</b><small>${t.set ? "set by you" : t.id ? `${p.type.early ? "early read, " : ""}${p.type.signs.filter((s) => s.hit).map(sigText).join(", ")}` : "close to a solid regular, or too few hands"}</small></div>
      <div><span>Their result</span><b class="${p.per100 > 0 ? "up" : p.per100 < 0 ? "down" : ""}">${signed(p.per100)} bb/100</b><small>${signed(p.net)}bb over ${plural(p.hands, "hand")}, at your tables</small></div>
      <div><span>You against them</span><b class="${p.withHero.heroNet > 0 ? "up" : p.withHero.heroNet < 0 ? "down" : ""}">${p.withHero.hands ? `${signed(p.withHero.heroNet)}bb` : "–"}</b><small>${plural(p.withHero.hands, "hand")} you both played, ${p.withHero.flops} to a flop</small></div>
    </div>
    <h4>What to do against them</h4>
    ${ex.length ? `${exploitList(ex.slice(0, 5))}${ex.length > 5 ? `<details class="op-more"><summary>${ex.length - 5} more</summary>${exploitList(ex.slice(5))}</details>` : ""}`
      : `<p class="hint">Nothing stands out yet: their stats are close to a solid regular's${p.hands < 100 ? ", or there are too few hands to tell" : ""}.</p>`}
    <div class="op-actions">
      ${p.withHero.keys.length ? `<button class="primary" data-act="drill-hands">Drill your hands against ${esc(p.name)} (${p.withHero.keys.length})</button>` : ""}
      ${profile ? `<button class="secondary" data-act="drill-type">Drill against a ${esc(profile.name.toLowerCase())}</button>` : ""}
    </div>
    ${profile ? `<p class="hint">${esc(profile.blurb)} Drilling against the type uses the solve on the local server: the Drill plays the other seat like a ${esc(profile.name.toLowerCase())} and scores you against the best exploit.</p>` : ""}
    <div class="op-stats">
      <div class="op-tablewrap"><h4>Preflop</h4><table class="combos op-stattable"><thead><tr><th>Stat</th><th>Them</th><th>Regular</th><th>Chances</th></tr></thead>
        <tbody>${O.STATS.filter((s) => s.street === "pre").map((s) => statRow(p, s)).join("")}</tbody></table>
        ${opens.length ? `<p class="meta">Opens first in by seat: ${opens.join(" · ")}</p>` : ""}</div>
      <div class="op-tablewrap"><h4>After the flop</h4><table class="combos op-stattable"><thead><tr><th>Stat</th><th>Them</th><th>Regular</th><th>Chances</th></tr></thead>
        <tbody>${O.STATS.filter((s) => s.street === "post").map((s) => statRow(p, s)).join("")}
        <tr class="${p.af !== null && (p.af > O.AF_BAND[1] ? "high" : p.af < O.AF_BAND[0] ? "low" : "")}"><td title="(bets + raises) / calls after the flop">AF</td><td><b>${afText(p.af)}</b></td><td>${O.AF_BAND[0]}–${O.AF_BAND[1]}</td><td>${p.post.agg + p.post.call} bets, raises and calls</td></tr></tbody></table></div>
    </div>
    ${p.shown.length ? `<h4>Hands they showed down</h4><ul class="op-shown">${p.shown.slice(0, 12).map((s) => `<li><button class="linkish" data-hand="${esc(s.key)}">${cardsHtml(s.cards, "tiny")}</button>
        <span>${esc(s.pos)}${s.board ? ` · ${cardsHtml(s.board, "tiny")}` : ""}</span><small>${dateText(s.t)}</small></li>`).join("")}</ul>
        ${p.shown.length > 12 ? `<p class="meta">And ${p.shown.length - 12} more.</p>` : ""}` : ""}
    <div class="op-notes">
      <h4>Your notes</h4>
      <label>Player type <select id="op-type">
        <option value="">From their stats${p.type.name ? ` (${esc(p.type.name)})` : ""}</option>
        <option value="none" ${state.notes[p.key]?.type === "none" ? "selected" : ""}>No type</option>
        ${PROFILES.map((x) => `<option value="${x.id}" ${state.notes[p.key]?.type === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}
      </select></label>
      <label>Note <textarea id="op-note" rows="3" placeholder="Tells, timing, how they play big pots…">${esc(note)}</textarea></label>
    </div>`;
}

function exploitList(list) {
  const what = (e) => (e.id === "af" ? `AF ${afText(e.value)}` : e.id === "gap" ? `VPIP minus PFR ${pct(e.value)} points` : `${esc(O.STAT[e.id].name)} ${pct(e.value)}%`);
  const band = (e) => (e.id === "gap" ? "" : `, against ${e.id === "af" ? `${e.band[0]}–${e.band[1]}` : `${pct(e.band[0])}–${pct(e.band[1])}%`} for a solid regular`);
  return `<ul class="op-exploits">${list.map((e) => `<li class="${e.early ? "early" : ""}"><p>${esc(e.text)}</p>
    <small>${what(e)}${band(e)}, ${plural(e.chances, "chance")}${e.early ? " · early read" : ""}</small></li>`).join("")}</ul>`;
}

function setNote(key, patch) {
  const cur = { note: "", type: null, ...(state.notes[key] || {}), ...patch };
  if (cur.note || cur.type) state.notes[key] = cur;
  else delete state.notes[key];
  O.saveNotes(state.notes);
}

function onClick(e) {
  const t = e.target.closest("button, tr[data-key]");
  if (!t) return;
  if (t.dataset.sort) {
    if (state.sort === t.dataset.sort) state.dir = -state.dir;
    else {
      state.sort = t.dataset.sort;
      state.dir = t.dataset.sort === "name" ? 1 : -1;
    }
    savePrefs();
    return render();
  }
  if (t.dataset.key) {
    state.open = state.open === t.dataset.key ? null : t.dataset.key;
    render();
    if (state.open && window.matchMedia?.("(max-width: 1100px)").matches) state.root.querySelector("#op-detail")?.scrollIntoView({ block: "start", behavior: "smooth" });
    return;
  }
  if (t.dataset.hand) return state.hooks.onOpenHand?.(t.dataset.hand);
  const p = state.players.find((x) => x.key === state.open);
  const act = t.dataset.act;
  if (act === "hands") return state.hooks.onOpenHands?.();
  if (act === "close") {
    state.open = null;
    return render();
  }
  if (!p) return;
  if (act === "drill-hands") return state.hooks.onDrill?.({ hands: { keys: p.withHero.keys, label: `hands against ${p.name}` } });
  if (act === "drill-type") {
    const id = typeOf(p).id;
    if (id) return state.hooks.onDrill?.({ live: { opponent: id } });
  }
}

function onInput(e) {
  if (e.target.id === "op-search") {
    state.search = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const input = state.root.querySelector("#op-search");
    input.focus();
    input.setSelectionRange(pos, pos);
  } else if (e.target.id === "op-note" && state.open) setNote(state.open, { note: e.target.value.slice(0, 2000) });
}

function onChange(e) {
  if (e.target.id === "op-min") {
    state.min = +e.target.value;
    savePrefs();
    render();
  } else if (e.target.id === "op-type" && state.open) {
    setNote(state.open, { type: e.target.value || null });
    render();
  }
}
