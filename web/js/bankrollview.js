// Bankroll tab: your real results by session, stake and date, with what the solver says your
// leaks cost you at the same tables. Sessions come from your imported hands (Hands tab) and from
// the ones you log by hand (live games, or sites the import can't read).

import * as B from "./bankroll.js";
import * as D from "./handdata.js";
import * as P from "./progress.js";
import { cardsHtml } from "./cards.js";

const PREFS = "pokertrainer.bankrollview.v1";
const RANGES = [["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["all", "All time"]];
const VENUES = [["all", "Live and online"], ["online", "Online"], ["live", "Live"]];
const PAGE = 30;

const state = {
  root: null,
  hooks: {},
  data: B.emptyData(),
  hand: [], // sessions from your hand histories
  range: "all",
  venue: "all",
  stake: "all",
  open: null, // the session shown in full
  editing: null, // a logged session's id being edited, or "new"
  shown: PAGE,
  message: "",
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;
const signed = (x, d = 1) => (x == null ? "–" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}`);
const dateText = (t) => new Date(t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const shortDate = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const timeText = (t) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const hoursText = (mins) => (mins >= 60 ? `${(mins / 60).toFixed(mins >= 600 ? 0 : 1)}h` : `${Math.max(1, Math.round(mins))}m`);
const upDown = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || "{}");
    if (RANGES.some(([id]) => id === p.range)) state.range = p.range;
    if (VENUES.some(([id]) => id === p.venue)) state.venue = p.venue;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ range: state.range, venue: state.venue }));
  } catch {}
}

/** hooks: {onDrill(spec), onOpenHand(key)} */
export async function initBankroll(root, hooks = {}) {
  state.root = root;
  state.hooks = hooks;
  loadPrefs();
  root.innerHTML = `<div class="bankrollview"><div id="br-body"><p class="hint">Loading your results…</p></div></div>`;
  root.addEventListener("click", onClick);
  D.onHandsChange(() => {
    if (root.isConnected && !root.hidden) refreshBankroll();
  });
  let resize;
  window.addEventListener("resize", () => {
    clearTimeout(resize);
    resize = setTimeout(() => root.isConnected && !root.hidden && drawChart(), 150);
  });
  await refreshBankroll();
}

/** Reads your hands and logged sessions again and redraws. */
export async function refreshBankroll() {
  if (!state.root) return;
  state.data = B.loadBankroll();
  let rows = [];
  try {
    rows = await D.loadRows();
  } catch {}
  state.rows = rows;
  state.hand = B.handSessions(rows);
  render();
}

function save() {
  if (!B.saveBankroll(state.data)) state.message = "Your browser didn't let this page save. Export a backup before you close it.";
}

// ---- What's shown ------------------------------------------------------------------------------

function everything() {
  return B.allSessions(state.data, state.hand, state.rows || []);
}

function windowBounds(list) {
  const earliest = list.reduce((m, s) => Math.min(m, s.t), Date.now());
  return P.rangeBounds(state.range, Date.now(), earliest);
}

function shown(list = everything()) {
  const { from, to } = windowBounds(list);
  return B.filterSessions(list, { from: state.range === "all" ? -Infinity : from, to, venue: state.venue, stake: state.stake });
}

function currency(list) {
  return state.data.settings.cur || B.mainCurrency(list.length ? list : everything(), "$");
}

// ---- Page --------------------------------------------------------------------------------------

function render() {
  const body = state.root.querySelector("#br-body");
  const all = everything();
  if (!all.length && state.editing !== "new") {
    body.innerHTML = `<section class="panel br-start">
      <h3>Track your results</h3>
      <p>Your sessions show up here on their own once you import hand histories in the <b>Hands</b> tab: each one with its result, the rake
        you paid, how lucky your all-ins were and how far your decisions were from the solver. For live games and sites the import can't read,
        log a session by hand.</p>
      <div class="br-actions"><button class="primary" data-act="new">Log a session</button> <button class="secondary" data-act="import">Import a backup</button></div>
      <input type="file" id="br-file" accept=".json,application/json" hidden>
    </section>`;
    wire(body);
    return;
  }
  const list = shown(all);
  const cur = currency(list);
  const msg = state.message;
  state.message = "";
  body.innerHTML = `
    ${msg ? `<p class="hd-notice">${esc(msg)}</p>` : ""}
    <div class="pg-filters">${filtersHtml(all)}</div>
    <div class="pg-kpis">${kpisHtml(list, all, cur)}</div>
    <figure class="panel pg-chart br-chart"><figcaption><h3>${chartTitle()}</h3><small class="meta" id="br-chartnote"></small></figcaption>
      <div class="pg-plot" id="br-plot"></div></figure>
    <div class="hd-grid">
      <div class="hd-main">
        ${state.editing ? `<section class="panel" id="br-form">${formHtml()}</section>` : ""}
        <section class="panel" id="br-list">${listHtml(list)}</section>
        <section class="panel">${stakesHtml(list)}</section>
      </div>
      <div class="hd-side">
        ${leaksHtml(list)}
        ${mistakesHtml(list)}
        ${tagsHtml(list)}
        <section class="panel">${bankrollHtml(all, cur)}</section>
        <section class="panel">${backupHtml()}</section>
      </div>
    </div>`;
  wire(body);
  drawChart();
}

function chartTitle() {
  return state.data.settings.start || state.data.moves.length ? "Bankroll" : "Results over time";
}

function filtersHtml(all) {
  const stakes = B.byStake(all);
  return `
    <div class="tabs" id="br-range">${RANGES.map(([id, name]) => `<button data-range="${id}" class="${id === state.range ? "active" : ""}">${name}</button>`).join("")}</div>
    <label class="pg-src">Games <select id="br-venue">${VENUES.map(([id, name]) => `<option value="${id}" ${id === state.venue ? "selected" : ""}>${name}</option>`).join("")}</select></label>
    <label class="pg-src">Stakes <select id="br-stake"><option value="all">All stakes</option>
      ${stakes.map((s) => `<option value="${esc(s.id)}" ${s.id === state.stake ? "selected" : ""}>${esc(s.label)} ${s.venue}</option>`).join("")}</select></label>
    <button class="primary br-new" data-act="new">Log a session</button>`;
}

function kpisHtml(list, all, cur) {
  const t = B.totals(list);
  const r = B.winRates(list);
  const tile = (label, value, note, cls = "") => `<div class="pg-tile"><span>${label}</span><b class="${cls}">${value}</b><small>${note}</small></div>`;
  const inCur = t.money[cur] || 0;
  const others = Object.keys(t.money).filter((c) => c !== cur);
  const bankroll = B.bankrollSeries(all, state.data.moves, { start: state.data.settings.start, cur }).at(-1).value;
  const showRoll = state.data.settings.start || state.data.moves.length;
  return [
    tile("Result", B.money(inCur, cur, { sign: true }), `${plural(t.sessions, "session")}${others.length ? `, plus ${others.map((c) => B.money(t.money[c], c, { sign: true })).join(", ")}` : ""}`, upDown(inCur)),
    tile("Win rate", r.per100 != null ? `${signed(r.per100)}bb` : r.perHour != null ? `${signed(r.perHour)}bb` : "–",
      r.per100 != null ? `per 100 hands, ${plural(r.hands, "hand")}${r.perHour != null ? ` · ${signed(r.perHour)}bb an hour` : ""}` : r.perHour != null ? `an hour, over ${r.hours.toFixed(1)} hours` : "Add hands or times to your sessions",
      upDown(r.per100 ?? r.perHour)),
    tile("Without all-in luck", r.adjPer100 != null ? `${signed(r.adjPer100)}bb` : "–",
      r.adjPer100 != null ? `per 100 hands from your hand histories, ${plural(t.allins, "all-in")} at their equity` : "From your hand histories", upDown(r.adjPer100)),
    tile("Lost to mistakes", r.lossPer100 != null ? `${r.lossPer100.toFixed(1)}bb` : "–",
      r.lossPer100 != null ? `per 100 hands: EV the solver says your decisions gave up` : "Import hands to see what your leaks cost"),
    showRoll ? tile("Bankroll", B.money(bankroll, cur), `${B.money(state.data.settings.start, cur)} at the start, deposits and withdrawals included`) : tile("Time played", t.mins ? hoursText(t.mins) : "–", `${plural(t.minsTimed, "session")} with a time`),
  ].join("");
}

// ---- Chart -------------------------------------------------------------------------------------

function drawChart() {
  const el = state.root?.querySelector("#br-plot");
  if (!el) return;
  const all = everything();
  const list = shown(all);
  const cur = currency(list);
  const roll = state.data.settings.start || state.data.moves.length;
  // The bankroll counts every session; without one, the running result of the sessions shown.
  const series = roll
    ? B.bankrollSeries(all, state.data.moves, { start: state.data.settings.start, cur })
    : B.bankrollSeries(list, [], { start: 0, cur });
  const from = state.range === "all" ? -Infinity : windowBounds(all).from;
  const points = series.filter((p, i) => p.t >= from || (i + 1 < series.length && series[i + 1].t >= from));
  const note = state.root.querySelector("#br-chartnote");
  const skipped = list.filter((s) => s.cur !== cur).length;
  if (note) note.textContent = skipped ? `${plural(skipped, "session")} in other currencies left out` : "";
  if (points.length < 2) {
    el.innerHTML = `<p class="hint">One more session and this shows how your ${roll ? "bankroll" : "results"} move.</p>`;
    return;
  }
  const width = Math.max(280, el.clientWidth || 600);
  const height = 210;
  const pad = { l: 56, r: 14, t: 10, b: 26 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const vals = points.map((p) => p.value);
  let lo = Math.min(...vals, roll ? Infinity : 0);
  let hi = Math.max(...vals, roll ? -Infinity : 0);
  if (hi - lo < 1e-9) {
    hi += 1;
    lo -= 1;
  }
  const span = hi - lo;
  lo -= span * 0.05;
  hi += span * 0.05;
  const x = (i) => pad.l + (points.length === 1 ? w / 2 : (i / (points.length - 1)) * w);
  const y = (v) => pad.t + h - ((v - lo) / (hi - lo)) * h;
  const ticks = niceTicks(lo, hi);
  const svg = [`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(`${chartTitle()}: ${B.money(vals.at(-1), cur)} now`)}">`];
  for (const t of ticks) {
    svg.push(`<line class="pg-grid" x1="${pad.l}" x2="${width - pad.r}" y1="${y(t)}" y2="${y(t)}"/>`);
    svg.push(`<text class="pg-tick" x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end">${esc(B.money(t, cur, { digits: Math.abs(hi - lo) < 20 ? 2 : 0 }))}</text>`);
  }
  if (!roll && lo < 0 && hi > 0) svg.push(`<line class="pg-axis" x1="${pad.l}" x2="${width - pad.r}" y1="${y(0)}" y2="${y(0)}"/>`);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  svg.push(`<path class="pg-line" d="${path}"/>`);
  const every = Math.max(1, Math.ceil(points.length / 60));
  points.forEach((p, i) => {
    if (p.kind === "start" || (i % every && i !== points.length - 1)) return;
    const label = p.kind === "move" ? `${p.change > 0 ? "Deposit" : "Withdrawal"} ${B.money(p.change, cur, { sign: true })}` : `${p.item.label} ${p.item.venue}: ${B.money(p.change, cur, { sign: true })}`;
    svg.push(`<circle class="pg-dot ${p.kind === "move" ? "br-move" : p.change < 0 ? "br-loss" : ""}" cx="${x(i)}" cy="${y(p.value)}" r="${points.length > 40 ? 2.5 : 4}"><title>${esc(`${shortDate(p.t)} · ${label} · ${B.money(p.value, cur)}`)}</title></circle>`);
  });
  const labels = Math.max(2, Math.min(6, Math.floor(w / 90)));
  for (let k = 0; k < labels; k++) {
    const i = Math.round((k / (labels - 1)) * (points.length - 1));
    svg.push(`<text class="pg-tick" x="${x(i)}" y="${height - 6}" text-anchor="${k === 0 ? "start" : k === labels - 1 ? "end" : "middle"}">${esc(shortDate(points[i].t))}</text>`);
  }
  svg.push("</svg>");
  el.innerHTML = svg.join("");
}

function niceTicks(lo, hi) {
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

// ---- Sessions ------------------------------------------------------------------------------------

function listHtml(list) {
  const page = list.slice(0, state.shown);
  if (!list.length) return `<h3>Sessions</h3><p class="hint">No sessions match.</p>`;
  return `<h3>Sessions <small>${plural(list.length, "session")}</small></h3>
    <div class="scroll"><table class="combos br-sessions">
      <thead><tr><th>Date</th><th>Game</th><th>Length</th><th>Result</th><th>bb/100</th><th>Mistakes</th></tr></thead>
      <tbody>${page.map((s) => `<tr data-id="${esc(s.id)}" tabindex="0" class="${s.id === state.open ? "chosen" : ""}">
        <td>${shortDate(s.t)}<small>${timeText(s.t)}</small></td>
        <td>${esc(s.label)}<small>${esc(s.site || (s.venue === "live" ? "Live" : "Online"))}${s.tags?.length ? ` · ${esc(s.tags.join(", "))}` : ""}</small></td>
        <td>${s.mins ? hoursText(s.mins) : "–"}<small>${s.hands ? plural(s.hands, "hand") : ""}</small></td>
        <td class="${upDown(s.money)}">${B.money(s.money, s.cur, { sign: true })}<small>${signed(s.netBb)}bb</small></td>
        <td>${s.hands ? signed((s.netBb / s.hands) * 100) : "–"}</td>
        <td>${s.auto ? (s.graded ? `${s.mistakes}<small>${s.lossBb.toFixed(1)}bb lost</small>` : "–") : s.logged ? `${s.mistakes}<small>in ${plural(s.logged, "logged hand")}</small>` : `<span class="meta">logged</span>`}</td>
      </tr>${s.id === state.open ? `<tr class="br-detailrow"><td colspan="6">${detailHtml(s)}</td></tr>` : ""}`).join("")}</tbody>
    </table></div>
    ${list.length > page.length ? `<button class="link" data-act="more">Show ${Math.min(PAGE, list.length - page.length)} more</button>` : ""}`;
}

function detailHtml(s) {
  const tags = s.tags || [];
  const tagChips = [...new Set([...B.TAGS, ...tags])].map((t) => `<label class="br-tag"><input type="checkbox" value="${esc(t)}" ${tags.includes(t) ? "checked" : ""}> ${esc(t)}</label>`).join("");
  const notes = `<div class="br-notes">
      <div class="br-tags">${tagChips}</div>
      <label>Your own tag <input type="text" id="br-tagnew" placeholder="e.g. 3-tabling" maxlength="30"></label>
      <label>Note <textarea id="br-note" rows="2" placeholder="How it went, what to work on">${esc(s.note || "")}</textarea></label>
      <button class="secondary" data-act="savenote" data-id="${esc(s.id)}">Save tags and note</button>
    </div>`;
  if (!s.auto) {
    return `<div class="br-detail">
      <p>${esc(dateText(s.t))}, ${timeText(s.t)}${s.mins ? ` for ${hoursText(s.mins)}` : ""} · ${esc(s.venue === "live" ? "Live" : "Online")}${s.site ? ` at ${esc(s.site)}` : ""} ·
        bought in for ${B.money(s.buyin, s.cur)}, cashed out ${B.money(s.cashout, s.cur)}${s.hands ? ` · ${plural(s.hands, "hand")}` : ""}</p>
      ${s.note ? `<p class="br-notetext">${esc(s.note)}</p>` : ""}
      ${s.logged ? loggedHandsHtml(s) : ""}
      ${notes}
      <div class="br-actions"><button class="secondary" data-act="edit" data-id="${esc(s.id)}">Edit</button>
        <button class="link danger" data-act="delete" data-id="${esc(s.id)}">Delete this session</button></div>
    </div>`;
  }
  const leaks = P.leakTable(s.entries).slice(0, 3);
  const costly = B.costliestHands(s, 4);
  return `<div class="br-detail">
    <p>${esc(dateText(s.t))}, ${timeText(s.t)} to ${timeText(s.end)} · ${esc(s.site)} · ${s.stakes.map((x) => `${esc(x.label)}: ${plural(x.hands, "hand")}, ${B.money(x.money, x.cur, { sign: true })}`).join(" · ")}</p>
    <div class="br-facts">
      <div><span>Rake you paid</span><b>${B.money(s.rakeMoney, s.cur)}</b></div>
      <div><span>All-in luck</span><b class="${upDown(s.luckMoney)}">${s.allins ? B.money(s.luckMoney, s.cur, { sign: true }) : "–"}</b><small>${s.allins ? `${plural(s.allins, "all-in")} with cards shown` : "no all-ins with cards shown"}</small></div>
      <div><span>Graded decisions</span><b>${s.graded}</b><small>${s.mistakes} mistake${s.mistakes === 1 ? "" : "s"}, ${s.analyzed} hand${s.analyzed === 1 ? "" : "s"} analyzed after the flop</small></div>
      <div><span>EV lost to mistakes</span><b>${s.lossBb.toFixed(1)}bb</b><small>${B.money(s.lossBb * s.bb, s.cur)} at ${esc(s.stakes[0].label)}</small></div>
    </div>
    ${leaks.length ? `<h4>Where you lost the most</h4><ul class="br-leaks">${leaks.map((l) => `<li><span>${esc(l.label)}</span><span>${l.n - l.ok} of ${l.n} wrong · ${l.loss.toFixed(1)}bb</span></li>`).join("")}</ul>` : ""}
    ${costly.length ? `<h4>Costliest hands</h4><ul class="br-hands">${costly.map((h) => `<li><button class="link" data-act="hand" data-key="${esc(h.key)}">${cardsHtml(h.cards, "tiny")} ${esc(h.pos || "")}, ${timeText(h.t)}</button>
      <span>${h.loss.toFixed(2)}bb lost · ${signed(h.net)}bb</span></li>`).join("")}</ul>` : ""}
    <div class="br-actions">
      ${s.mistakes && state.hooks.onDrill ? `<button class="primary" data-act="drill" data-id="${esc(s.id)}">Drill this session's mistakes</button>` : ""}
      ${s.graded && s.analyzed < s.rows.filter((r) => r.sum.flop).length ? `<span class="hint">Analyze its hands after the flop in the Hands tab for the rest of the mistakes.</span>` : ""}
    </div>
    ${notes}
  </div>`;
}

/** The hands you logged at the table in the Live tab during a logged session, as the solver grades them. */
function loggedHandsHtml(s) {
  const costly = B.costliestHands(s, 4);
  return `<div class="br-facts">
      <div><span>Hands you logged</span><b>${s.logged}</b><small>in the Live tab</small></div>
      <div><span>Graded decisions</span><b>${s.graded}</b><small>${s.mistakes} mistake${s.mistakes === 1 ? "" : "s"}, ${s.analyzed} hand${s.analyzed === 1 ? "" : "s"} analyzed after the flop</small></div>
      <div><span>EV lost to mistakes</span><b>${s.lossBb.toFixed(1)}bb</b><small>${B.money(s.lossBb * s.bb, s.cur)}, in the hands you logged</small></div>
    </div>
    ${costly.length ? `<h4>Costliest hands you logged</h4><ul class="br-hands">${costly.map((h) => `<li><button class="link" data-act="hand" data-key="${esc(h.key)}">${cardsHtml(h.cards, "tiny")} ${esc(h.pos || "")}, ${timeText(h.t)}</button>
      <span>${h.loss.toFixed(2)}bb lost · ${signed(h.net)}bb</span></li>`).join("")}</ul>` : ""}
    ${s.mistakes && state.hooks.onDrill ? `<div class="br-actions"><button class="primary" data-act="drill" data-id="${esc(s.id)}">Drill this session's mistakes</button></div>` : ""}`;
}

// ---- Logging a session ---------------------------------------------------------------------------

function formHtml() {
  const s = state.editing === "new" ? null : state.data.sessions.find((x) => x.id === state.editing);
  const last = state.data.sessions.slice().sort((a, b) => b.t - a.t)[0];
  const base = s || { t: Date.now() - 4 * 3600000, mins: 240, venue: last?.venue || "live", site: last?.site || "", sb: last?.sb || 1, bb: last?.bb || 2, cur: last?.cur ?? currency(everything()), buyin: "", cashout: "", hands: "", tags: [], note: "" };
  const d = new Date(base.t);
  const date = P.dayKey(base.t);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `<h3>${s ? "Edit the session" : "Log a session"}</h3>
    <form id="br-sessionform" class="br-form">
      <label>Date <input type="date" name="date" value="${date}" required></label>
      <label>Started <input type="time" name="time" value="${time}"></label>
      <label>Hours played <input type="number" name="hours" min="0" step="0.25" value="${base.mins ? +(base.mins / 60).toFixed(2) : ""}"></label>
      <label>Game <select name="venue"><option value="live" ${base.venue === "live" ? "selected" : ""}>Live</option><option value="online" ${base.venue === "online" ? "selected" : ""}>Online</option></select></label>
      <label>Where <input type="text" name="site" value="${esc(base.site)}" placeholder="Casino or site" maxlength="60"></label>
      <label>Stakes <input type="text" name="stakes" value="${esc(B.stakesLabel(base.sb, base.bb, base.cur))}" placeholder="$1/$2" required></label>
      <label>Bought in for <input type="number" name="buyin" min="0" step="any" value="${base.buyin}" required placeholder="all your buy-ins, added up"></label>
      <label>Cashed out <input type="number" name="cashout" min="0" step="any" value="${base.cashout}" required></label>
      <label>Hands <input type="number" name="hands" min="0" step="1" value="${base.hands || ""}" placeholder="if you know"></label>
      <label class="br-wide">Note <textarea name="note" rows="2">${esc(base.note)}</textarea></label>
      <p class="hint br-wide">Online sessions from hand histories you import show up on their own. Log those only for sites the Hands tab can't read, or they'd count twice.</p>
      <p class="error br-wide" id="br-formerror" hidden></p>
      <div class="br-actions br-wide"><button class="primary" type="submit">${s ? "Save" : "Add the session"}</button> <button class="secondary" type="button" data-act="cancel">Cancel</button></div>
    </form>`;
}

function readForm(form) {
  const f = new FormData(form);
  const stakes = B.parseStakes(f.get("stakes"));
  if (!stakes) return { error: "Write the stakes as small blind / big blind, like $1/$2 or 0.25/0.50." };
  const [y, m, d] = String(f.get("date")).split("-").map(Number);
  const [hh, mm] = String(f.get("time") || "12:00").split(":").map(Number);
  const t = new Date(y, m - 1, d, hh || 0, mm || 0).getTime();
  if (!Number.isFinite(t)) return { error: "Pick the date." };
  const buyin = parseFloat(f.get("buyin"));
  const cashout = parseFloat(f.get("cashout"));
  if (!Number.isFinite(buyin) || !Number.isFinite(cashout)) return { error: "Fill in the buy-in and the cash-out." };
  const prev = state.editing !== "new" ? state.data.sessions.find((x) => x.id === state.editing) : null;
  return {
    session: B.cleanSession({
      id: prev?.id || B.uid(), t, mins: (parseFloat(f.get("hours")) || 0) * 60, venue: f.get("venue"), site: f.get("site"),
      sb: stakes.sb, bb: stakes.bb, cur: stakes.cur || prev?.cur || currency(everything()), buyin, cashout, hands: parseInt(f.get("hands"), 10) || 0,
      tags: prev?.tags || [], note: f.get("note"),
    }),
  };
}

// ---- Side panels ---------------------------------------------------------------------------------

function leaksHtml(list) {
  const leaks = B.leakCosts(list).slice(0, 6);
  if (!leaks.length) return `<section class="panel"><h3>What your leaks cost</h3><p class="hint">Import hand histories in the Hands tab: each leak the solver finds
    in your sessions shows here in bb per 100 hands and in money at your stakes.</p></section>`;
  const top = Math.max(...leaks.map((l) => l.per100), 1e-9);
  const { cur, bb } = leaks[0];
  return `<section class="panel" id="br-leakpanel"><h3>What your leaks cost <small>at ${B.money(bb, cur)} a big blind</small></h3>
    <ul class="br-leakcost">${leaks.map((l) => `<li>
      <div><span>${esc(l.label)}</span><b>${B.money(l.money1k, cur)}</b></div>
      <div class="pg-share" style="margin-left:0"><span style="width:${(l.per100 / top) * 100}%"></span></div>
      <small>${l.per100.toFixed(2)}bb per 100 hands · ${l.n - l.ok} of ${l.n} decisions wrong ${state.hooks.onDrill ? `· <button class="link" data-act="drillleak" data-leak="${esc(l.id)}">Drill it</button>` : ""}</small>
    </li>`).join("")}</ul>
    <p class="hint">Money per 1,000 hands: the EV the solver says each situation costs you, at the stake you play most in these sessions.</p></section>`;
}

function mistakesHtml(list) {
  const mv = B.mistakesVsResults(list);
  if (!mv) return "";
  const row = (label, x) => `<tr><td>${label}<small>${plural(x.sessions, "session")}, ${plural(x.hands, "hand")}</small></td>
    <td>${x.loss100.toFixed(1)}</td><td class="${upDown(x.per100)}">${signed(x.per100)}</td><td class="${upDown(x.adj100)}">${signed(x.adj100)}</td></tr>`;
  return `<section class="panel"><h3>Mistakes and results</h3>
    <table class="combos br-mv"><thead><tr><th>Your sessions</th><th>EV lost</th><th>Won</th><th>No luck</th></tr></thead>
      <tbody>${row("Fewest mistakes", mv.clean)}${row("Most mistakes", mv.sloppy)}</tbody></table>
    <p class="hint">bb per 100 hands. Your sessions from hand histories split in half by how much EV your decisions gave up; "No luck" takes out
      all-in luck. Short runs swing a lot, so look at this again after a few thousand hands.</p></section>`;
}

function tagsHtml(list) {
  const tags = B.byTag(list);
  if (!tags.length) return "";
  return `<section class="panel"><h3>By how you played</h3>
    <table class="combos br-tagtable"><thead><tr><th>Tag</th><th>Sessions</th><th>Result</th><th>Win rate</th></tr></thead>
    <tbody>${tags.map((t) => {
      const cur = Object.keys(t.totals.money)[0] ?? "";
      const rate = t.rates.per100 != null ? `${signed(t.rates.per100)}bb/100` : t.rates.perHour != null ? `${signed(t.rates.perHour)}bb/h` : "–";
      return `<tr><td>${esc(t.tag)}</td><td>${t.sessions.length}</td><td class="${upDown(t.totals.money[cur])}">${B.money(t.totals.money[cur] || 0, cur, { sign: true })}</td><td>${rate}</td></tr>`;
    }).join("")}</tbody></table>
    <p class="hint">Tag a session when you open it: tired, tilted, at your best. Over time this shows which ones cost you.</p></section>`;
}

function stakesHtml(list) {
  const stakes = B.byStake(list);
  if (!stakes.length) return `<h3>By stake</h3><p class="hint">No sessions match.</p>`;
  return `<h3>By stake</h3>
    <div class="scroll"><table class="combos br-stakes">
      <thead><tr><th>Stakes</th><th>Sessions</th><th>Hands</th><th>Hours</th><th>Result</th><th>bb/100</th><th>bb/hour</th><th>No luck</th><th>Lost to mistakes</th><th>Rake</th></tr></thead>
      <tbody>${stakes.map((s) => {
        const t = s.totals;
        const r = s.rates;
        return `<tr><td>${esc(s.label)}<small>${s.venue === "live" ? "Live" : "Online"}</small></td><td>${t.sessions}</td><td>${t.hands ? t.hands.toLocaleString() : "–"}</td>
          <td>${t.mins ? (t.mins / 60).toFixed(1) : "–"}</td><td class="${upDown(t.money[s.cur])}">${B.money(t.money[s.cur] || 0, s.cur, { sign: true })}</td>
          <td>${r.per100 != null ? signed(r.per100) : "–"}${r.stdev100 ? `<small>±${r.stdev100.toFixed(0)} sd</small>` : ""}</td><td>${r.perHour != null ? signed(r.perHour) : "–"}</td>
          <td>${r.adjPer100 != null ? signed(r.adjPer100) : "–"}</td><td>${r.lossPer100 != null ? `${r.lossPer100.toFixed(1)}<small>bb/100</small>` : "–"}</td>
          <td>${t.rake[s.cur] ? B.money(t.rake[s.cur], s.cur) : "–"}</td></tr>`;
      }).join("")}</tbody></table></div>
    <p class="hint">bb/100 counts sessions with a hand count, bb/hour the ones with a time. "No luck" is your hand histories' win rate with every all-in
      (cards shown, before the river) paid at its equity. A win rate over a few thousand hands still swings by several bb/100 either way.</p>`;
}

function bankrollHtml(all, cur) {
  const st = state.data.settings;
  const value = B.bankrollSeries(all, state.data.moves, { start: st.start, cur }).at(-1).value;
  const stakes = B.byStake(all).filter((s) => s.cur === cur).slice(0, 4);
  const levels = stakes.length ? B.buyinsAt(value, stakes, st.buyins) : [];
  const moves = state.data.moves.slice().sort((a, b) => b.t - a.t).slice(0, 5);
  return `<h3>Bankroll</h3>
    <form id="br-settings" class="br-form br-compact">
      <label>Starting bankroll <input type="number" name="start" step="any" value="${st.start || ""}" placeholder="0"></label>
      <label>Currency <input type="text" name="cur" value="${esc(st.cur || cur)}" maxlength="4"></label>
      <label>Buy-ins you want behind <input type="number" name="buyins" min="1" step="1" value="${st.buyins}"></label>
      <div class="br-actions br-wide"><button class="secondary" type="submit">Save</button></div>
    </form>
    ${levels.length && (st.start || state.data.moves.length) ? `<ul class="br-levels">${levels.map((l) => `<li><span>${esc(l.label)} ${l.venue}</span>
      <b class="${l.ok ? "up" : "down"}">${l.buyins.toFixed(1)} buy-ins</b></li>`).join("")}</ul>
      <p class="hint">A buy-in is 100 big blinds. ${levels.some((l) => !l.ok) ? `Under ${st.buyins} buy-ins a normal downswing can cost you the bankroll for that stake.` : `Every stake you play has ${st.buyins} buy-ins or more behind it.`}</p>` : ""}
    ${state.hooks.onOpenVariance ? `<p class="hint"><button class="link" data-act="variance">Your risk of ruin and the roll to move up</button></p>` : ""}
    <form id="br-move" class="br-form br-compact">
      <label>Deposit (+) or withdrawal (−) <input type="number" name="amount" step="any" required></label>
      <label>On <input type="date" name="date" value="${P.dayKey(Date.now())}"></label>
      <div class="br-actions br-wide"><button class="secondary" type="submit">Add</button></div>
    </form>
    ${moves.length ? `<ul class="br-moves">${moves.map((m) => `<li><span>${shortDate(m.t)}</span><b class="${upDown(m.amount)}">${B.money(m.amount, cur, { sign: true })}</b>
      <button class="x" data-act="unmove" data-id="${esc(m.id)}" title="Remove">×</button></li>`).join("")}</ul>` : ""}`;
}

function backupHtml() {
  return `<h3>Backup</h3>
    <p class="hint">Logged sessions, tags, notes and your bankroll are kept in this browser. Save a backup now and then, or a spreadsheet of every session.</p>
    <div class="br-actions"><button class="secondary" data-act="export">Save a backup</button> <button class="secondary" data-act="import">Import a backup</button>
      <button class="secondary" data-act="csv">Spreadsheet (CSV)</button></div>
    <input type="file" id="br-file" accept=".json,application/json" hidden>`;
}

// ---- Events --------------------------------------------------------------------------------------

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function wire(body) {
  body.querySelector("#br-range")?.addEventListener("click", (e) => {
    const r = e.target.closest("button")?.dataset.range;
    if (!r) return;
    state.range = r;
    state.shown = PAGE;
    savePrefs();
    render();
  });
  body.querySelector("#br-venue")?.addEventListener("change", (e) => {
    state.venue = e.target.value;
    savePrefs();
    render();
  });
  body.querySelector("#br-stake")?.addEventListener("change", (e) => {
    state.stake = e.target.value;
    render();
  });
  const file = body.querySelector("#br-file");
  file?.addEventListener("change", async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const r = B.mergeBackup(state.data, await f.text());
      state.data = r.data;
      save();
      state.message = `Imported ${plural(r.added, "session")} and ${plural(r.moves, "deposit or withdrawal", "deposits and withdrawals")}.`;
    } catch {
      state.message = "That file isn't a backup from this tab.";
    }
    render();
  });
  const list = body.querySelector("#br-list tbody");
  const pick = (tr) => {
    state.open = state.open === tr.dataset.id ? null : tr.dataset.id;
    render();
  };
  list?.addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (tr && !e.target.closest(".br-detail")) pick(tr);
  });
  list?.addEventListener("keydown", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (tr && e.target === tr && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      pick(tr);
    }
  });
  body.querySelector("#br-sessionform")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const r = readForm(e.target);
    const err = body.querySelector("#br-formerror");
    if (r.error || !r.session) {
      err.hidden = false;
      err.textContent = r.error || "Check the numbers.";
      return;
    }
    const i = state.data.sessions.findIndex((x) => x.id === r.session.id);
    if (i >= 0) state.data.sessions[i] = r.session;
    else state.data.sessions.push(r.session);
    save();
    state.editing = null;
    state.open = r.session.id;
    render();
  });
  body.querySelector("#br-settings")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    state.data.settings = { start: parseFloat(f.get("start")) || 0, cur: String(f.get("cur") || "").trim().slice(0, 4), buyins: Math.max(1, parseInt(f.get("buyins"), 10) || 30) };
    save();
    render();
  });
  body.querySelector("#br-move")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const amount = parseFloat(f.get("amount"));
    if (!Number.isFinite(amount) || !amount) return;
    const [y, m, d] = String(f.get("date")).split("-").map(Number);
    const t = Number.isFinite(y) ? new Date(y, m - 1, d, 12).getTime() : Date.now();
    state.data.moves.push({ id: B.uid(), t, amount, note: "" });
    save();
    render();
  });
}

/** Buttons anywhere in the tab, wired once on the tab itself. */
function onClick(e) {
  {
    const b = e.target.closest("[data-act]");
    if (!b || b.tagName === "FORM") return;
    const act = b.dataset.act;
    const id = b.dataset.id;
    if (act === "variance") {
      state.hooks.onOpenVariance?.();
    } else if (act === "new") {
      state.editing = "new";
      render();
      state.root.querySelector("#br-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (act === "edit") {
      state.editing = id;
      render();
      state.root.querySelector("#br-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (act === "cancel") {
      state.editing = null;
      render();
    } else if (act === "delete") {
      if (b.dataset.confirm !== "1") {
        b.dataset.confirm = "1";
        b.textContent = "Click again to delete it";
        return;
      }
      state.data.sessions = state.data.sessions.filter((x) => x.id !== id);
      delete state.data.notes[id];
      save();
      state.open = null;
      render();
    } else if (act === "savenote") {
      const detail = b.closest(".br-detail");
      const tags = [...detail.querySelectorAll(".br-tag input:checked")].map((x) => x.value);
      const extra = detail.querySelector("#br-tagnew").value.trim();
      if (extra) tags.push(extra);
      const note = detail.querySelector("#br-note").value;
      const logged = state.data.sessions.find((x) => x.id === id);
      if (logged) {
        logged.tags = [...new Set(tags)];
        logged.note = note;
      } else {
        state.data.notes[id] = { tags: [...new Set(tags)], note };
      }
      save();
      render();
    } else if (act === "drill") {
      const s = everything().find((x) => x.id === id);
      if (s) state.hooks.onDrill?.({ hands: { keys: s.keys, label: `your ${s.label} session on ${shortDate(s.t)}` } });
    } else if (act === "drillleak") {
      state.hooks.onDrill?.({ hands: { leak: b.dataset.leak } });
    } else if (act === "hand") {
      state.hooks.onOpenHand?.(b.dataset.key);
    } else if (act === "more") {
      state.shown += PAGE;
      render();
    } else if (act === "unmove") {
      state.data.moves = state.data.moves.filter((m) => m.id !== id);
      save();
      render();
    } else if (act === "export") {
      download(`pokertrainer-bankroll-${P.dayKey(Date.now())}.json`, JSON.stringify(state.data, null, 1), "application/json");
    } else if (act === "csv") {
      download(`pokertrainer-sessions-${P.dayKey(Date.now())}.csv`, B.sessionsCsv(shown()), "text/csv");
    } else if (act === "import") {
      state.root.querySelector("#br-file")?.click();
    }
  }
}
