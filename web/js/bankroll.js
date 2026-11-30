// Bankroll: your real results, by session, stake and date, next to the leaks the solver finds in
// the same hands. Pure functions; bankrollview.js draws the tab.
//
// Two kinds of sessions:
//   from your hand histories  hands at one site with less than 30 minutes between them, worked
//                             out every time from the imported hands (Hands tab). Each one has
//                             its result, the rake you paid, all-in luck, and the decisions the
//                             solver graded in it: EV lost, mistakes and the costliest situations.
//   logged by hand            live games, or sites the import can't read: date, length, stakes,
//                             buy-in and cash-out.
// Kept in localStorage (pokertrainer.bankroll.v1):
//   {sessions: [logged sessions], moves: [deposits and withdrawals], notes: {session id: {tags, note}},
//    settings: {start, cur, buyins}}
// A logged session: {id, t (start, ms), mins, venue ("live" | "online"), site, sb, bb (money),
//   cur, buyin, cashout, hands (or 0), tags: [], note}.

import * as P from "./progress.js";
import { decisionEntries, positions } from "./hands.js";
import { idsOf, scoreIds } from "./handeval.js";
import { stakeKey } from "./rake.js";

export const STORE = "pokertrainer.bankroll.v1";
export const GAP = 30 * 60000; // a longer break between hands starts a new session
export const TAGS = ["A-game", "Tired", "Tilted", "Distracted", "Short session", "Played too long", "New stake", "Good table", "Tough table"];
const HAND_MINUTES = 1.25; // a hand's length, added to the last hand of a session

const r2 = (x) => Math.round(x * 100) / 100;

// ---- Storage -----------------------------------------------------------------------------------

export function emptyData() {
  return { sessions: [], moves: [], notes: {}, settings: { start: 0, cur: "", buyins: 30 } };
}

/** The saved bankroll data, or an empty one. Anything malformed is dropped, not trusted. */
export function loadBankroll(storage = globalThis.localStorage) {
  const out = emptyData();
  try {
    const d = JSON.parse(storage?.getItem(STORE) || "null");
    if (!d || typeof d !== "object") return out;
    if (Array.isArray(d.sessions)) out.sessions = d.sessions.map(cleanSession).filter(Boolean);
    if (Array.isArray(d.moves)) out.moves = d.moves.filter((m) => m && Number.isFinite(+m.amount) && Number.isFinite(+m.t)).map((m) => ({ id: String(m.id || uid()), t: +m.t, amount: +m.amount, note: String(m.note || "") }));
    if (d.notes && typeof d.notes === "object") {
      for (const [k, v] of Object.entries(d.notes)) {
        if (v && typeof v === "object") out.notes[k] = { tags: cleanTags(v.tags), note: String(v.note || "") };
      }
    }
    if (d.settings && typeof d.settings === "object") {
      out.settings.start = Number.isFinite(+d.settings.start) ? +d.settings.start : 0;
      out.settings.cur = String(d.settings.cur || "");
      out.settings.buyins = +d.settings.buyins > 0 ? +d.settings.buyins : 30;
    }
  } catch {}
  return out;
}

export function saveBankroll(data, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function uid() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function cleanTags(tags) {
  return Array.isArray(tags) ? [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 12) : [];
}

/** A logged session with every field checked, or null. */
export function cleanSession(s) {
  if (!s || typeof s !== "object") return null;
  const t = +s.t;
  const bb = +s.bb;
  const buyin = +s.buyin;
  const cashout = +s.cashout;
  if (!Number.isFinite(t) || !(bb > 0) || !Number.isFinite(buyin) || !Number.isFinite(cashout)) return null;
  return {
    id: String(s.id || uid()), t, mins: Math.max(0, +s.mins || 0), venue: s.venue === "online" ? "online" : "live",
    site: String(s.site || "").slice(0, 60), sb: +s.sb > 0 ? +s.sb : bb / 2, bb, cur: String(s.cur ?? "$").slice(0, 4),
    buyin, cashout, hands: Math.max(0, Math.round(+s.hands || 0)), tags: cleanTags(s.tags), note: String(s.note || "").slice(0, 2000),
  };
}

/**
 * Reads stakes as people write them: "1/2", "$1/$2", "0.25/0.5", "NL50" or "50NL" (a 50-cent
 * big blind... no: NL50 is $0.25/$0.50, 50 big blinds to the dollar of buy-in 100bb). Returns
 * {sb, bb, cur} or null.
 */
export function parseStakes(text) {
  const s = String(text || "").trim();
  const nl = /^(?:nl|NL)\s*(\d+(?:\.\d+)?)$|^(\d+(?:\.\d+)?)\s*(?:nl|NL)$/.exec(s);
  if (nl) {
    const buyin = +(nl[1] || nl[2]); // NL50: a 100bb buy-in is $50
    return { sb: buyin / 200, bb: buyin / 100, cur: "$" };
  }
  const m = /^([^\d\s./]*)\s*(\d+(?:\.\d+)?)\s*\/\s*([^\d\s./]*)\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  const sb = +m[2];
  const bb = +m[4];
  if (!(bb > 0) || !(sb > 0) || sb > bb) return null;
  return { sb, bb, cur: m[1] || m[3] || "" };
}

/** "$1/$2", "€0.25/€0.50". */
export function stakesLabel(sb, bb, cur = "") {
  const f = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(2));
  return `${cur}${f(sb)}/${cur}${f(bb)}`;
}

/** Money with its currency: "$12.50", "−€3". */
export function money(x, cur = "", { sign = false, digits } = {}) {
  const d = digits ?? (Math.abs(x) >= 1000 || Number.isInteger(r2(x)) ? 0 : 2);
  const abs = Math.abs(x).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  const s = x < 0 ? "−" : sign && x > 0 ? "+" : "";
  return `${s}${cur}${abs}`;
}

// ---- All-in luck -------------------------------------------------------------------------------

/**
 * For a hand that was all-in between you and one other player before the river, with their cards
 * shown: your equity when the money went in and the result you'd expect from it, in bb.
 * {street, equity, expected, actual, luck = actual - expected}, or null.
 */
export function allInLuck(hand, { samples = 20000 } = {}) {
  if (!hand?.cards || !hand.actions?.length) return null;
  const last = hand.actions.at(-1);
  if (last.kind !== "call" || last.street >= 3) return null;
  const folded = new Set();
  for (const a of hand.actions) if (a.kind === "fold") folded.add(a.name);
  const alive = hand.players.filter((p) => p.active && !folded.has(p.name)).map((p) => p.name);
  if (alive.length !== 2 || !alive.includes(hand.hero)) return null;
  if (!hand.actions.some((a) => a.allin && alive.includes(a.name))) return null;
  const villain = alive.find((n) => n !== hand.hero);
  const theirs = hand.shown?.[villain];
  if (!theirs) return null;
  const known = [0, 3, 4][last.street];
  if ((hand.board || []).length < known) return null;
  const board = (hand.board || []).slice(0, known).join("");
  const equity = equityExact(hand.cards, theirs, board, samples);
  if (equity == null) return null;
  const pot = (hand.pot || 0) - (hand.rake || 0);
  const invested = hand.invested?.[hand.hero] || 0;
  const expected = equity * pot - invested;
  return { street: last.street, equity, expected: r2(expected), actual: hand.net, luck: r2(hand.net - expected) };
}

/** Heads-up equity of `a` against `b` on a board of 0, 3 or 4 cards: exact after the flop, sampled before it. */
export function equityExact(a, b, board, samples = 20000) {
  const ha = idsOf(a);
  const hb = idsOf(b);
  const bd = board ? idsOf(board) : [];
  const dead = new Set([...ha, ...hb, ...bd]);
  if (dead.size !== ha.length + hb.length + bd.length) return null;
  const deck = [];
  for (let id = 0; id < 52; id++) if (!dead.has(id)) deck.push(id);
  const need = 5 - bd.length;
  let won = 0;
  let n = 0;
  const score = (extra) => {
    const sa = scoreIds([...ha, ...bd, ...extra]);
    const sb = scoreIds([...hb, ...bd, ...extra]);
    won += sa > sb ? 1 : sa === sb ? 0.5 : 0;
    n++;
  };
  if (need <= 2) {
    if (need === 1) for (const c of deck) score([c]);
    else for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) score([deck[i], deck[j]]);
  } else {
    // A fixed seed, so the same hand always gets the same number.
    let seed = 0x9e3779b9 ^ (ha[0] * 31 + ha[1] * 17 + hb[0] * 7 + hb[1]);
    const rand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 4294967296;
    };
    const pick = deck.slice();
    for (let s = 0; s < samples; s++) {
      for (let k = 0; k < need; k++) {
        const j = k + Math.floor(rand() * (pick.length - k));
        [pick[k], pick[j]] = [pick[j], pick[k]];
      }
      score(pick.slice(0, need));
    }
  }
  return n ? won / n : null;
}

// ---- Sessions ------------------------------------------------------------------------------------

/**
 * Sessions from your imported hands (handdata.js loadRows rows): hands at one site with less
 * than `gap` between them, the newest first. Each has its result in money and bb, rake paid,
 * all-in luck and the solver's grades of your decisions.
 */
export function handSessions(rows, { gap = GAP, luck = allInLuck } = {}) {
  const bySite = new Map();
  for (const r of rows) {
    if (!r.hand?.t) continue;
    // Hands you logged at a live table belong to the live session you logged (its buy-in and
    // cash-out are the result): they're added to it in allSessions, not made into sessions.
    if (r.hand.site === "Live") continue;
    const site = r.hand.site || "Other";
    if (!bySite.has(site)) bySite.set(site, []);
    bySite.get(site).push(r);
  }
  const out = [];
  for (const [site, list] of bySite) {
    list.sort((a, b) => a.hand.t - b.hand.t);
    let cur = null;
    for (const r of list) {
      if (!cur || r.hand.t - cur.lastT > gap) {
        cur = { site, rows: [], firstT: r.hand.t, lastT: r.hand.t };
        out.push(cur);
      }
      cur.rows.push(r);
      cur.lastT = r.hand.t;
    }
  }
  return out.map((g) => summarizeHandSession(g, luck)).sort((a, b) => b.t - a.t);
}

function summarizeHandSession(g, luck) {
  const stakes = new Map();
  let money = 0;
  let netBb = 0;
  let luckBb = 0;
  let luckMoney = 0;
  let allins = 0;
  let rakeMoney = 0;
  for (const r of g.rows) {
    const h = r.hand;
    const key = stakeKey(h);
    let s = stakes.get(key);
    if (!s) stakes.set(key, (s = { key, label: stakesLabel(h.sb, h.bb, h.cur), sb: h.sb, bb: h.bb, cur: h.cur, hands: 0, money: 0, netBb: 0, luckBb: 0 }));
    s.hands += 1;
    s.money += h.net * h.bb;
    s.netBb += h.net;
    money += h.net * h.bb;
    netBb += h.net;
    // Rake you paid: the pot's rake, shared by what you put in (as rake.js does).
    if (h.rake > 0 && h.pot > 0) rakeMoney += h.rake * Math.max(0, Math.min(1, (h.invested?.[h.hero] || 0) / h.pot)) * h.bb;
    const l = luck(h);
    if (l) {
      allins += 1;
      luckBb += l.luck;
      luckMoney += l.luck * h.bb;
      s.luckBb += l.luck;
    }
  }
  const main = [...stakes.values()].sort((a, b) => b.hands - a.hands)[0];
  const entries = decisionEntries(g.rows);
  const graded = entries.length;
  const lossBb = entries.reduce((t, e) => t + e.loss, 0);
  const cur = main.cur;
  const mins = (g.lastT - g.firstT) / 60000 + HAND_MINUTES;
  return {
    id: `hh|${g.rows[0].hand.key}`, auto: true, venue: "online", site: g.site, t: g.firstT, end: g.lastT, mins,
    hands: g.rows.length, keys: g.rows.map((r) => r.hand.key), stakes: [...stakes.values()].sort((a, b) => b.hands - a.hands),
    sb: main.sb, bb: main.bb, cur, label: [...stakes.values()].map((s) => s.label).join(", "),
    money: r2(money), netBb: r2(netBb), rakeMoney: r2(rakeMoney), allins, luckBb: r2(luckBb), luckMoney: r2(luckMoney),
    graded, mistakes: entries.filter((e) => !e.ok).length, lossBb: r2(lossBb),
    analyzed: g.rows.filter((r) => r.post).length, entries, rows: g.rows,
  };
}

/**
 * A logged session in the same shape as one from your hands. `rows` are the hands you logged in it
 * in the Live tab (handdata.js rows): the solver's grades of your decisions in them count toward
 * the session, while its result stays the cash-out against the buy-in.
 */
export function loggedSession(s, rows = []) {
  const money = s.cashout - s.buyin;
  const entries = decisionEntries(rows);
  return {
    ...s, auto: false, end: s.t + s.mins * 60000, label: stakesLabel(s.sb, s.bb, s.cur),
    money: r2(money), netBb: r2(money / s.bb), stakes: [{ key: `${s.venue}|${s.cur}|${s.sb}|${s.bb}`, label: stakesLabel(s.sb, s.bb, s.cur), sb: s.sb, bb: s.bb, cur: s.cur, hands: s.hands, money, netBb: money / s.bb, luckBb: 0 }],
    rakeMoney: 0, allins: 0, luckBb: 0, luckMoney: 0,
    graded: entries.length, mistakes: entries.filter((e) => !e.ok).length, lossBb: r2(entries.reduce((t, e) => t + e.loss, 0)),
    analyzed: rows.filter((r) => r.post).length, entries, rows, keys: rows.map((r) => r.hand.key), logged: rows.length,
  };
}

/**
 * Every session, the newest first, with your tags and notes on the ones from hand histories.
 * `rows` (handdata.js rows) are searched for live hands logged in each logged session.
 */
export function allSessions(data, handSess, rows = []) {
  const tagged = handSess.map((s) => ({ ...s, tags: data.notes[s.id]?.tags || [], note: data.notes[s.id]?.note || "" }));
  const live = new Map();
  for (const r of rows) {
    const id = r.hand?.site === "Live" ? r.hand.session : null;
    if (!id) continue;
    if (!live.has(id)) live.set(id, []);
    live.get(id).push(r);
  }
  return [...tagged, ...data.sessions.map((s) => loggedSession(s, live.get(s.id) || []))].sort((a, b) => b.t - a.t);
}

/** Sessions that match the window and filters: {from, to, venue: "all" | "live" | "online", stake: key or "all"}. */
export function filterSessions(list, { from = -Infinity, to = Infinity, venue = "all", stake = "all" } = {}) {
  return list.filter((s) => s.t >= from && s.t < to && (venue === "all" || s.venue === venue)
    && (stake === "all" || stakeId(s) === stake));
}

/** The stake a session counts under: "$1/$2 live" and "$1/$2 online" are kept apart. */
export function stakeId(s) {
  return `${s.venue}|${s.cur}|${s.sb}|${s.bb}`;
}

/** Totals of a list of sessions; amounts in money are per currency, so mixed currencies don't add up. */
export function totals(list) {
  const t = { sessions: list.length, hands: 0, handsAuto: 0, mins: 0, minsTimed: 0, netBb: 0, netBbAuto: 0, won: 0, luckBb: 0, allins: 0,
    graded: 0, mistakes: 0, lossBb: 0, lossHands: 0, rake: {}, money: {} };
  for (const s of list) {
    t.hands += s.hands || 0;
    if (s.auto) {
      t.handsAuto += s.hands;
      t.netBbAuto += s.netBb;
    }
    if (s.mins > 0) {
      t.mins += s.mins;
      t.minsTimed += 1;
    }
    t.netBb += s.netBb;
    t.won += s.money > 0 ? 1 : 0;
    t.luckBb += s.luckBb || 0;
    t.allins += s.allins || 0;
    t.graded += s.graded || 0;
    t.mistakes += s.mistakes || 0;
    t.lossBb += s.lossBb || 0;
    if (s.graded) t.lossHands += s.hands;
    t.money[s.cur] = (t.money[s.cur] || 0) + s.money;
    if (s.rakeMoney) t.rake[s.cur] = (t.rake[s.cur] || 0) + s.rakeMoney;
  }
  return t;
}

/** Derived rates: bb per 100 hands (sessions with hand counts), bb per hour (timed sessions), EV lost per 100. */
export function winRates(list) {
  const counted = list.filter((s) => s.hands > 0);
  const hands = counted.reduce((n, s) => n + s.hands, 0);
  const bbCounted = counted.reduce((n, s) => n + s.netBb, 0);
  const timed = list.filter((s) => s.mins > 0);
  const hours = timed.reduce((n, s) => n + s.mins, 0) / 60;
  const bbTimed = timed.reduce((n, s) => n + s.netBb, 0);
  const auto = list.filter((s) => s.auto);
  const autoHands = auto.reduce((n, s) => n + s.hands, 0);
  const luck = auto.reduce((n, s) => n + s.luckBb, 0);
  const autoBb = auto.reduce((n, s) => n + s.netBb, 0);
  const graded = auto.filter((s) => s.graded);
  const gradedHands = graded.reduce((n, s) => n + s.hands, 0);
  const loss = graded.reduce((n, s) => n + s.lossBb, 0);
  return {
    hands, per100: hands ? (bbCounted / hands) * 100 : null,
    hours, perHour: hours > 0 ? bbTimed / hours : null,
    // Your hands' result with all-in luck taken out.
    adjPer100: autoHands ? ((autoBb - luck) / autoHands) * 100 : null,
    lossPer100: gradedHands ? (loss / gradedHands) * 100 : null,
    stdev100: stdevPer100(counted),
  };
}

/** Standard deviation of the win rate in bb per 100 hands, from per-session results (needs 5 sessions). */
function stdevPer100(list) {
  if (list.length < 5) return null;
  const hands = list.reduce((n, s) => n + s.hands, 0);
  const mean = list.reduce((n, s) => n + s.netBb, 0) / hands;
  // Each session's result has variance hands * sigma^2 (per hand), so pool the squared deviations.
  const v = list.reduce((n, s) => n + (s.netBb - mean * s.hands) ** 2, 0) / (list.length - 1) / (hands / list.length);
  return Math.sqrt(v) * 10;
}

/** Results per stake, the most played first. */
export function byStake(list) {
  const map = new Map();
  for (const s of list) {
    const id = stakeId(s);
    if (!map.has(id)) map.set(id, { id, label: s.label.split(", ")[0], venue: s.venue, cur: s.cur, sb: s.sb, bb: s.bb, sessions: [] });
    map.get(id).sessions.push(s);
  }
  return [...map.values()]
    .map((g) => ({ ...g, label: stakesLabel(g.sb, g.bb, g.cur), totals: totals(g.sessions), rates: winRates(g.sessions) }))
    .sort((a, b) => b.totals.hands - a.totals.hands || b.totals.mins - a.totals.mins);
}

/** Results per tag: how you do when you're tired, tilted or at your best. */
export function byTag(list) {
  const map = new Map();
  for (const s of list) for (const tag of s.tags || []) {
    if (!map.has(tag)) map.set(tag, []);
    map.get(tag).push(s);
  }
  return [...map].map(([tag, sessions]) => ({ tag, sessions, totals: totals(sessions), rates: winRates(sessions) }))
    .sort((a, b) => b.sessions.length - a.sessions.length);
}

/**
 * Your bankroll after every session and move, oldest first, in one currency:
 * [{t, value, change, kind: "start" | "session" | "move", item}]. Sessions in other currencies
 * are left out.
 */
export function bankrollSeries(list, moves, { start = 0, cur = "" } = {}) {
  const events = [
    ...list.filter((s) => s.cur === cur).map((s) => ({ t: s.end || s.t, change: s.money, kind: "session", item: s })),
    ...moves.map((m) => ({ t: m.t, change: m.amount, kind: "move", item: m })),
  ].sort((a, b) => a.t - b.t);
  let value = start;
  const out = [{ t: events.length ? events[0].t - 1 : Date.now(), value, change: 0, kind: "start", item: null }];
  for (const e of events) {
    value += e.change;
    out.push({ ...e, value: r2(value) });
  }
  return out;
}

/** The currency most of your sessions are in. */
export function mainCurrency(list, fallback = "$") {
  const n = new Map();
  for (const s of list) n.set(s.cur, (n.get(s.cur) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback;
}

/**
 * How many buy-ins (100 big blinds) the bankroll is at each stake, and whether it's enough by
 * your rule (`buyins`, 30 by default for cash games).
 */
export function buyinsAt(bankroll, stakeList, buyins = 30) {
  return stakeList.map((st) => {
    const n = bankroll / (100 * st.bb);
    return { ...st, buyins: n, ok: n >= buyins };
  });
}

// ---- Leaks in money ---------------------------------------------------------------------------

/**
 * The situations where the solver says you lose the most in a set of sessions from your hands,
 * as bb per 100 hands and money per 1,000 hands at the stake you play most there:
 * [{id, label, n, ok, loss (bb), per100, money1k, cur}].
 */
export function leakCosts(list) {
  const auto = list.filter((s) => s.auto && s.graded);
  const hands = auto.reduce((n, s) => n + s.hands, 0);
  if (!hands) return [];
  const entries = auto.flatMap((s) => s.entries);
  const bbMoney = new Map();
  for (const s of auto) for (const st of s.stakes) bbMoney.set(`${st.cur}|${st.bb}`, (bbMoney.get(`${st.cur}|${st.bb}`) || 0) + st.hands);
  const [mainKey] = [...bbMoney].sort((a, b) => b[1] - a[1])[0];
  const [cur, bb] = [mainKey.split("|")[0], +mainKey.split("|")[1]];
  return P.leakTable(entries).map((r) => ({
    id: r.id, label: r.label, n: r.n, ok: r.ok, loss: r.loss, spots: r.spots,
    per100: (r.loss / hands) * 100, money1k: (r.loss / hands) * 1000 * bb, cur, bb,
  }));
}

/** Hands of a session from your hands, the costliest mistakes first: [{key, loss, net, pos, cards}]. */
export function costliestHands(session, n = 5) {
  return session.rows
    .filter((r) => r.sum?.loss > 0)
    .sort((a, b) => b.sum.loss - a.sum.loss)
    .slice(0, n)
    .map((r) => ({ key: r.hand.key, loss: r.sum.loss, net: r.hand.net, pos: r.sum.pos || positions(r.hand).byName[r.hand.hero]?.pos, cards: r.hand.cards, t: r.hand.t }));
}

/**
 * Whether you play worse in sessions where you made more mistakes: sessions from your hands with
 * graded decisions split at the median EV lost per 100 hands, with each half's win rate.
 */
export function mistakesVsResults(list) {
  const graded = list.filter((s) => s.auto && s.graded && s.hands >= 20);
  if (graded.length < 4) return null;
  const rate = (s) => (s.lossBb / s.hands) * 100;
  const sorted = graded.slice().sort((a, b) => rate(a) - rate(b));
  const half = Math.floor(sorted.length / 2);
  const sum = (part) => {
    const hands = part.reduce((n, s) => n + s.hands, 0);
    return { sessions: part.length, hands, loss100: (part.reduce((n, s) => n + s.lossBb, 0) / hands) * 100, per100: (part.reduce((n, s) => n + s.netBb, 0) / hands) * 100,
      adj100: (part.reduce((n, s) => n + s.netBb - s.luckBb, 0) / hands) * 100 };
  };
  return { clean: sum(sorted.slice(0, half)), sloppy: sum(sorted.slice(half)) };
}

// ---- Backup --------------------------------------------------------------------------------------

/** The logged sessions as CSV, for a spreadsheet. */
export function sessionsCsv(list) {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["date", "start", "minutes", "venue", "site", "stakes", "currency", "hands", "buy-in", "cash-out", "result", "result (bb)", "EV lost (bb)", "mistakes", "tags", "note"];
  const lines = list.slice().sort((a, b) => a.t - b.t).map((s) => {
    const d = new Date(s.t);
    return [P.dayKey(s.t), `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`, Math.round(s.mins), s.venue, s.site, s.label, s.cur, s.hands,
      s.auto ? "" : s.buyin, s.auto ? "" : s.cashout, r2(s.money), r2(s.netBb), s.auto ? r2(s.lossBb) : "", s.auto ? s.mistakes : "", (s.tags || []).join("; "), s.note || ""].map(q).join(",");
  });
  return [head.map(q).join(","), ...lines].join("\n");
}

/** Merges a backup (the JSON this tab saves) into the data: sessions and moves by id, notes by session. */
export function mergeBackup(data, text) {
  const incoming = JSON.parse(text);
  const fake = { getItem: () => JSON.stringify(incoming) };
  const b = loadBankroll(fake);
  const have = new Set(data.sessions.map((s) => s.id));
  const haveMoves = new Set(data.moves.map((m) => m.id));
  const added = b.sessions.filter((s) => !have.has(s.id));
  const movesAdded = b.moves.filter((m) => !haveMoves.has(m.id));
  return {
    data: { ...data, sessions: [...data.sessions, ...added], moves: [...data.moves, ...movesAdded], notes: { ...b.notes, ...data.notes },
      settings: data.settings.start || data.settings.cur ? data.settings : b.settings },
    added: added.length, moves: movesAdded.length,
  };
}
